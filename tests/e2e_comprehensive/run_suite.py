#!/usr/bin/env python3
"""Pure-Python Playwright E2E test runner for tests/e2e_comprehensive (Tiers 1-5)."""

from __future__ import annotations

import argparse
import importlib.util
import json
import multiprocessing
import queue
import re
import sys
import time
import traceback
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from playwright.sync_api import Browser, sync_playwright  # noqa: E402

from tests.e2e_comprehensive.helpers.browser import TestSession  # noqa: E402
from tests.e2e_comprehensive.helpers.server import TestHTTPServer  # noqa: E402

TIER_DIRS = {
    1: THIS_DIR / "tier1",
    2: THIS_DIR / "tier2",
    3: THIS_DIR / "tier3",
    4: THIS_DIR / "tier4",
    5: THIS_DIR / "tier5",
}

_AREA_FROM_FILENAME_RE = re.compile(r"area([1-9])")


@dataclass(frozen=True)
class TestSpec:
    test_id: str
    file_path: str
    func_name: str
    tier: int
    area: str
    items: list[int] = field(default_factory=list)
    viewport: str = "mobile"
    subpath: bool = False
    description: str = ""


@dataclass
class TestResult:
    test_id: str
    tier: int
    area: str
    status: str  # "passed" | "failed" | "errored"
    duration_ms: int
    error_type: str | None = None
    error_message: str | None = None
    traceback_text: str | None = None


def _infer_area(file_path: Path, module_area: str | None, meta_area: str | None) -> str:
    if meta_area:
        return meta_area
    if module_area:
        return module_area
    m = _AREA_FROM_FILENAME_RE.search(file_path.stem)
    if m:
        return f"A{m.group(1)}"
    return "UNKNOWN"


def _load_module(file_path: Path):
    rel = file_path.relative_to(REPO_ROOT).with_suffix("")
    mod_name = ".".join(rel.parts)
    spec = importlib.util.spec_from_file_location(mod_name, str(file_path))
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load test module: {file_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    spec.loader.exec_module(module)
    return module


def _area_matches(test_area: str, filter_area: str | None) -> bool:
    if not filter_area:
        return True
    want = filter_area.strip().upper()
    actual = test_area.strip().upper()
    if want == actual:
        return True
    parts = [p.strip() for p in actual.split("+") if p.strip()]
    return want in parts


def discover_tests(
    *,
    tier_filter: str = "all",
    area_filter: str | None = None,
    pattern_filter: str | None = None,
) -> list[TestSpec]:
    tiers = [1, 2, 3, 4, 5] if tier_filter == "all" else [int(tier_filter)]
    discovered: list[TestSpec] = []

    for tier_num in tiers:
        tier_dir = TIER_DIRS[tier_num]
        if not tier_dir.is_dir():
            continue
        for file_path in sorted(tier_dir.glob("test_*.py")):
            module = _load_module(file_path)
            module_area = getattr(module, "AREA", None)
            rel_path = file_path.relative_to(THIS_DIR).as_posix()

            for attr_name in dir(module):
                if not attr_name.startswith("test_"):
                    continue
                obj = getattr(module, attr_name)
                if not callable(obj) or getattr(obj, "__module__", "") != module.__name__:
                    continue
                meta = getattr(obj, "_e2e_meta", {}) or {}
                area = _infer_area(file_path, module_area, meta.get("area"))
                tier = int(meta.get("tier", tier_num))
                items = [int(x) for x in meta.get("items", [])]
                viewport = str(meta.get("viewport", "mobile"))
                subpath = bool(meta.get("subpath", False))
                desc = str(meta.get("description") or (obj.__doc__ or "").strip())
                test_id = f"{rel_path}::{attr_name}"

                if not _area_matches(area, area_filter):
                    continue
                if pattern_filter:
                    needle = pattern_filter.lower()
                    if needle not in test_id.lower() and needle not in desc.lower():
                        continue

                discovered.append(
                    TestSpec(
                        test_id=test_id,
                        file_path=str(file_path),
                        func_name=attr_name,
                        tier=tier,
                        area=area,
                        items=items,
                        viewport=viewport,
                        subpath=subpath,
                        description=desc,
                    )
                )

    discovered.sort(key=lambda s: (s.tier, s.file_path, s.func_name))
    return discovered


def _execute_single_test(
    spec: TestSpec,
    server: TestHTTPServer,
    browser: Browser,
    timeout_ms: int,
) -> TestResult:
    started = time.perf_counter()
    server.clear_sw_override()
    server.reset_hits()

    session: TestSession | None = None
    try:
        module = _load_module(Path(spec.file_path))
        fn: Callable[[TestSession], Any] = getattr(module, spec.func_name)
        session = TestSession(
            browser,
            server.base_url,
            server=server,
            viewport=spec.viewport,
            use_subpath=spec.subpath,
            timeout_ms=timeout_ms,
        )
        fn(session)
        session.assert_clean()
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return TestResult(
            test_id=spec.test_id,
            tier=spec.tier,
            area=spec.area,
            status="passed",
            duration_ms=elapsed_ms,
        )
    except AssertionError as exc:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return TestResult(
            test_id=spec.test_id,
            tier=spec.tier,
            area=spec.area,
            status="failed",
            duration_ms=elapsed_ms,
            error_type=type(exc).__name__,
            error_message=str(exc),
            traceback_text=traceback.format_exc(),
        )
    except Exception as exc:  # noqa: BLE001
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return TestResult(
            test_id=spec.test_id,
            tier=spec.tier,
            area=spec.area,
            status="errored",
            duration_ms=elapsed_ms,
            error_type=type(exc).__name__,
            error_message=str(exc),
            traceback_text=traceback.format_exc(),
        )
    finally:
        server.clear_sw_override()
        if session is not None:
            session.close()


def _worker_main(task_queue: Any, result_queue: Any, timeout_ms: int) -> None:
    server = TestHTTPServer(REPO_ROOT).start()
    pw = sync_playwright().start()
    browser = pw.chromium.launch()
    try:
        while True:
            spec = task_queue.get()
            if spec is None:
                break
            res = _execute_single_test(spec, server, browser, timeout_ms)
            result_queue.put(res)
    finally:
        try:
            browser.close()
        except Exception:
            pass
        try:
            pw.stop()
        except Exception:
            pass
        server.stop()


def _run_sequential(specs: list[TestSpec], timeout_ms: int) -> list[TestResult]:
    results: list[TestResult] = []
    with TestHTTPServer(REPO_ROOT) as server:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                for spec in specs:
                    res = _execute_single_test(spec, server, browser, timeout_ms)
                    results.append(res)
                    _print_result_line(res)
            finally:
                browser.close()
    return results


def _run_parallel(specs: list[TestSpec], workers: int, timeout_ms: int) -> list[TestResult]:
    ctx = multiprocessing.get_context("spawn")
    task_queue = ctx.Queue()
    result_queue = ctx.Queue()

    actual_workers = min(workers, len(specs))
    procs = [
        ctx.Process(target=_worker_main, args=(task_queue, result_queue, timeout_ms), daemon=False)
        for _ in range(actual_workers)
    ]
    for p in procs:
        p.start()

    for spec in specs:
        task_queue.put(spec)
    for _ in range(actual_workers):
        task_queue.put(None)

    results: list[TestResult] = []
    per_result_timeout_s = max(120.0, (timeout_ms / 1000.0) * 24.0)
    poll_interval_s = 2.0
    last_progress = time.perf_counter()

    try:
        while len(results) < len(specs):
            try:
                res: TestResult = result_queue.get(timeout=poll_interval_s)
                results.append(res)
                _print_result_line(res)
                last_progress = time.perf_counter()
            except queue.Empty:
                any_alive = any(p.is_alive() for p in procs)
                if not any_alive and result_queue.empty():
                    exit_codes = [p.exitcode for p in procs]
                    print(
                        f"[run_suite] All worker processes exited unexpectedly before completing all tests "
                        f"(collected {len(results)}/{len(specs)}, exitcodes={exit_codes}).",
                        file=sys.stderr,
                        flush=True,
                    )
                    break
                if time.perf_counter() - last_progress >= per_result_timeout_s:
                    exit_codes = [p.exitcode for p in procs]
                    print(
                        f"[run_suite] Timed out after {per_result_timeout_s:.1f}s waiting for worker result "
                        f"(collected {len(results)}/{len(specs)}, exitcodes={exit_codes}).",
                        file=sys.stderr,
                        flush=True,
                    )
                    break
    finally:
        for p in procs:
            if p.is_alive():
                p.join(timeout=5.0)
            if p.is_alive():
                p.terminate()
                p.join(timeout=5.0)

    if len(results) < len(specs):
        seen_ids = {r.test_id for r in results}
        exit_codes = [p.exitcode for p in procs]
        for spec in specs:
            if spec.test_id not in seen_ids:
                err_res = TestResult(
                    test_id=spec.test_id,
                    tier=spec.tier,
                    area=spec.area,
                    status="errored",
                    duration_ms=0,
                    error_type="WorkerProcessError",
                    error_message=f"Worker died or timed out before reporting result (exitcodes={exit_codes})",
                    traceback_text=f"WorkerProcessError: Worker died or timed out before reporting result for {spec.test_id} (worker exitcodes={exit_codes})",
                )
                results.append(err_res)
                _print_result_line(err_res)

    order = {spec.test_id: idx for idx, spec in enumerate(specs)}
    results.sort(key=lambda r: order.get(r.test_id, 0))
    return results


def _print_result_line(res: TestResult) -> None:
    tag = {"passed": "PASS", "failed": "FAIL", "errored": "ERR "}[res.status]
    print(f"[{tag}] [T{res.tier}][{res.area}] {res.test_id} ({res.duration_ms} ms)", flush=True)


def _summarize(results: list[TestResult], elapsed_ms: int) -> dict[str, Any]:
    total = len(results)
    passed = sum(1 for r in results if r.status == "passed")
    failed = sum(1 for r in results if r.status == "failed")
    errored = sum(1 for r in results if r.status == "errored")

    tiers: dict[str, dict[str, int]] = {}
    for tier_num in (1, 2, 3, 4, 5):
        sub = [r for r in results if r.tier == tier_num]
        if sub:
            tiers[f"tier{tier_num}"] = {
                "total": len(sub),
                "passed": sum(1 for r in sub if r.status == "passed"),
                "failed": sum(1 for r in sub if r.status == "failed"),
                "errored": sum(1 for r in sub if r.status == "errored"),
            }

    return {
        "summary": {
            "total": total,
            "passed": passed,
            "failed": failed,
            "errored": errored,
            "duration_ms": elapsed_ms,
        },
        "tiers": tiers,
        "results": [asdict(r) for r in results],
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run comprehensive opaque-box Playwright E2E tests for Lovec Vltavinu v4."
    )
    parser.add_argument(
        "--tier",
        choices=["1", "2", "3", "4", "5", "all"],
        default="all",
        help="Tier to execute (1, 2, 3, 4, 5, or all).",
    )
    parser.add_argument(
        "--area",
        default=None,
        help="Filter by feature area (e.g. A1..A9 or A1+A4).",
    )
    parser.add_argument(
        "--pattern",
        default=None,
        help="Case-insensitive substring filter over test ID or description.",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=4,
        help="Number of parallel spawn worker processes (1 runs sequentially).",
    )
    parser.add_argument(
        "--timeout-ms",
        type=int,
        default=5000,
        help="Default Playwright action/wait timeout in milliseconds.",
    )
    parser.add_argument(
        "--json-out",
        default=None,
        help="Optional path to write structured JSON test report.",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="List matching tests without launching a browser.",
    )
    args = parser.parse_args(argv)
    if args.workers < 1:
        parser.error("--workers must be >= 1")
    if args.timeout_ms < 100:
        parser.error("--timeout-ms must be >= 100")
    return args


def main(argv: list[str] | None = None) -> int:
    try:
        args = parse_args(argv)
    except SystemExit as exc:
        # argparse exits 2 on invalid args; preserve 0 on --help
        return int(exc.code) if isinstance(exc.code, int) else 2

    try:
        specs = discover_tests(
            tier_filter=args.tier,
            area_filter=args.area,
            pattern_filter=args.pattern,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"[run_suite] Discovery error: {exc}", file=sys.stderr)
        traceback.print_exc()
        return 2

    if args.list:
        if not specs:
            print("[run_suite] Discovered 0 tests (no matching tests in tier1..tier5).")
            return 2
        for s in specs:
            items_txt = ",".join(str(i) for i in s.items) if s.items else "-"
            print(f"[T{s.tier}][{s.area}][items:{items_txt}] {s.test_id}")
        print(f"Total discovered: {len(specs)}")
        return 0

    if not specs:
        print("[run_suite] Discovered 0 tests matching filters; exiting with code 2.", file=sys.stderr)
        return 2

    suite_start = time.perf_counter()
    if args.workers == 1:
        results = _run_sequential(specs, args.timeout_ms)
    else:
        results = _run_parallel(specs, args.workers, args.timeout_ms)
    suite_ms = int((time.perf_counter() - suite_start) * 1000)

    report = _summarize(results, suite_ms)
    summary = report["summary"]

    failures = [r for r in results if r.status != "passed"]
    if failures:
        print("\n=== FAILURE / ERROR TRACEBACKS ===")
        for r in failures:
            print(f"\n--- {r.test_id} [{r.status.upper()}] ---")
            if r.traceback_text:
                print(r.traceback_text.rstrip())

    print("\n=== SUMMARY ===")
    for tier_key, tdata in report["tiers"].items():
        print(
            f"  {tier_key}: total={tdata['total']} passed={tdata['passed']} "
            f"failed={tdata['failed']} errored={tdata['errored']}"
        )
    print(
        f"  OVERALL: total={summary['total']} passed={summary['passed']} "
        f"failed={summary['failed']} errored={summary['errored']} ({summary['duration_ms']} ms)"
    )

    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    if summary["total"] > 0 and summary["failed"] == 0 and summary["errored"] == 0:
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
