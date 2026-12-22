import type * as LeafletNS from 'leaflet';

declare global {
    type DeviceOrientationEventConstructorIOS = typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<'granted' | 'denied'>;
    };

    interface DeviceOrientationEvent {
        readonly webkitCompassHeading?: number;
        readonly webkitCompassAccuracy?: number;
    }

    interface Window {
        L: typeof LeafletNS;
        DeviceOrientationEvent?: DeviceOrientationEventConstructorIOS;
    }

    type SiteType = 'safe' | 'danger' | 'west' | 'rare' | 'moravia' | 'cheb';
    type RegionKey = 'chlum' | 'besednice' | 'west' | 'rare' | 'moravia' | 'cheb';
    type ThemeMode = 'light' | 'dark' | 'sunlight' | 'system';

    interface SiteTypeMeta {
        color: string;
        badge: string;
        label: string;
        region: RegionKey;
        text: string;
    }

    interface RegionDefaults {
        color: string;
        texture: string;
        sediment: string;
        shape: string;
        qty: string;
        risks: string;
    }

    interface RegionInfo {
        title: string;
        subtitle: string;
        char: string;
        geo: string;
        hist: string;
    }

    interface Site {
        id?: string | number;
        name: string;
        lat: number;
        lng: number;
        type: SiteType;
        short?: string;
        desc?: string;
        color?: string;
        texture?: string;
        sediment?: string;
        shape?: string;
        depth?: string;
        history?: string;
        risks?: string;
        qty?: string;
        isPrivate?: boolean;
    }

    type SiteFieldStatus = 'zorano' | 'strniste' | 'kukurice' | 'repka' | 'zatravneno' | 'zastaveno' | '';

    interface SiteVisitEntry {
        date: string;
        status: SiteFieldStatus;
        note?: string;
    }

    interface SiteMeta {
        siteId: string | number;
        status: SiteFieldStatus;
        rating: number;
        visits: SiteVisitEntry[];
        updatedAt: number;
    }

    type PhotoRole = 'insitu' | 'surface' | 'backlight' | 'scale' | 'other';

    interface FindPhotoRef {
        photoId: string;
        role: PhotoRole;
        createdAt: number;
    }

    type DamageGrade = '100% celotvar' | 'Drobný oťuk' | 'Úlomek' | 'Fragment' | 'Šperk';

    interface Find {
        id: number;
        date: string;
        lat: number;
        lng: number;
        accuracy: number | null;
        customName: string;
        weight: string;
        state: string;
        color: string;
        shape: string;
        note: string;
        nearestSite: string;
        hasPhoto: boolean;
        image?: string;
        trackId?: number | null;
        needsDetails?: boolean;
        photos?: FindPhotoRef[];
        lengthMm?: number | null;
        widthMm?: number | null;
        thicknessMm?: number | null;
        damageGrade?: DamageGrade | string;
        tags?: string[];
        updatedAt?: number;
    }

    type TrackTuplePoint = [number, number] | [number, number, number];
    type TrackPoint = TrackTuplePoint | { lat: number; lng: number; t?: number };

    interface Track {
        id: number;
        name: string;
        date: string;
        startedAt: number;
        endedAt: number;
        durationSec: number;
        distanceM: number;
        nearestSite: string;
        findsCount: number;
        visibleOnMap: boolean;
        points: TrackTuplePoint[];
        /** group = stopa jiného člena společné výpravy: počítá se do prohledané plochy, ne do mých kilometrů */
        source?: 'gps' | 'gpx_import' | 'group';
        swathWidthM?: number;
    }

    interface ActiveTrackState {
        id: number;
        startedAt: number;
        elapsedBeforePauseMs: number;
        lastResumeMs: number;
        paused: boolean;
        points: TrackTuplePoint[];
        distanceM: number;
        /** Šířka záběru zvolená pro tuhle výpravu (navádění po řádcích). */
        swathWidthM?: number;
    }

    interface TrackDraft extends ActiveTrackState {
        key?: string;
        updatedAt?: number;
    }

    interface GpxWaypoint {
        lat: number;
        lng: number;
        name: string;
        desc: string;
        timeIso: string | null;
    }

    interface GpxParseResult {
        tracks: Track[];
        waypoints: GpxWaypoint[];
    }

    type WeatherRating = 'dry' | 'raining' | 'ideal' | 'moderate' | 'upcoming';

    interface WeatherAnalysis {
        rain24h: number;
        rain72h: number;
        forecast24h: number;
        hoursSinceRain: number | null;
        currentTemp: number | null;
        rating: WeatherRating;
        label: string;
        tip: string;
        soilTemp0cm?: number | null;
        frostRisk24h?: boolean;
        sunshineHours24h?: number | null;
        sunriseIso?: string | null;
        sunsetIso?: string | null;
        daylightText?: string | null;
    }

    interface WeatherRegionRow {
        key: RegionKey;
        label: string;
        lat: number;
        lng: number;
        analysis: WeatherAnalysis | null;
    }

    type WeatherResult =
        | { status: 'ok'; data: WeatherAnalysis; cached: boolean; stale?: boolean; cachedAt?: number }
        | { status: 'offline'; stale?: boolean }
        | { status: 'error' };

    interface MapLayerConfig {
        id: string;
        kind?: 'base' | 'overlay';
        name: string;
        badge?: string;
        urlTemplate: string;
        attribution: string;
        minZoom?: number;
        maxZoom: number;
        offlineMinZoom?: number;
        offlineMaxZoom: number;
        cors?: boolean;
        offlineSupported?: boolean;
        defaultOpacity?: number;
        className?: string;
        avgTileKB?: number;
        estimatedTileKB?: number;
        wmsLayers?: string;
        format?: string;
        transparent?: boolean;
        wmsVersion?: string;
        version?: string;
        styles?: string;
        srs?: string;
        zoomHint?: string;
        dynamicLayers?: string;
        exportParams?: Record<string, string>;
        serviceParams?: Record<string, string | number | boolean>;
        protocol?: 'xyz' | 'wms' | 'esri-export';
    }

    type MapLayer = MapLayerConfig;

    interface MapOverlay extends MapLayerConfig {
        kind: 'overlay';
    }

    interface MapPrefs {
        baseLayerId: string;
        overlays: Record<string, { enabled: boolean; opacity: number }>;
        swathWidthM: 0 | 3 | 4;
    }

    /** Souhlas majitele se vstupem na pole. */
    interface FieldConsent {
        granted: boolean;
        owner: string;
        contact: string;
        /** YYYY-MM-DD nebo prázdné = bez omezení */
        until: string;
        note: string;
    }

    interface QuickPosition {
        lat: number;
        lng: number;
        acc: number | null;
    }

    interface PlaceFacts {
        kind: 'field' | 'private' | 'public';
        ref: number;
        name: string;
        lat: number;
        lng: number;
        status: string;
        rating: number;
        findsCount: number;
        lastVisitAt: number;
        consentState?: string;
    }

    interface FieldPolygon {
        consent?: FieldConsent;
        fieldStatus?: SiteFieldStatus;
        id: number;
        name: string;
        category: string;
        points: [number, number][];
        areaM2: number;
        visibleOnMap: boolean;
        createdAt: number;
        updatedAt: number;
    }

    type OfflinePreset = 'overview' | 'standard' | 'detail';

    interface OfflineRegion {
        id: number;
        name: string;
        layerId: string;
        preset?: OfflinePreset | string;
        overlayIds?: string[];
        minZoom: number;
        maxZoom: number;
        bounds: { north: number; south: number; east: number; west: number };
        urls: string[];
        tileCount: number;
        approxBytes: number;
        createdAt: number;
    }

    interface TilesBoundsPlan {
        urls: string[];
        items?: TileDownloadItem[];
        capped: boolean;
        zStart?: number;
        zEnd?: number;
    }

    interface TileDownloadItem {
        url: string;
        cors?: boolean;
    }

    interface TileDownloadProgress {
        done: number;
        saved: number;
        failed: number;
        total: number;
    }

    type LeafletTileLayerConstructor = new (
        urlTemplate?: string,
        options?: LeafletNS.TileLayerOptions
    ) => LeafletNS.TileLayer;

    interface AopkArea {
        id?: string | number;
        c?: string | number;
        kod?: string | number;
        k?: string;
        kat?: string;
        n?: string;
        nazev?: string;
        l?: number;
        tier?: 'mzchu' | 'vzchu' | 'op' | string;
        url?: string;
        b?: [number, number, number, number];
        bbox?: [number, number, number, number];
        p?: [number, number][][][];
        rings?: [number, number][][];
    }

    interface AopkHit {
        kod?: string;
        kat: string;
        nazev: string;
        tier?: string;
        zona?: string;
        url?: string;
        source: 'offline' | 'online';
        severity: 'strict' | 'warn' | 'info';
    }

    interface CgsGeologyInfo {
        rock: string;
        rockType?: string;
        era?: string;
        system?: string;
        series?: string;
        stage?: string;
        formation?: string;
        genesis?: string;
        area?: string;
        region?: string;
        regionalUnit?: string;
        mineralogy?: string;
        grainSize?: string;
        rockColor?: string;
        texture?: string;
        sheet?: string;
    }

    interface ClusterSiteEntry {
        kind: 'site' | 'find';
        lat: number;
        lng: number;
        name: string;
        type?: SiteType;
        color: string;
        siteIndex?: number;
        findId?: number;
        isPrivate?: boolean;
        radius?: number;
        fillOpacity?: number;
    }

    type ClusterNode<T extends { lat: number; lng: number; type?: SiteType } = ClusterSiteEntry> =
        | {
            type: 'single';
            lat: number;
            lng: number;
            item: T;
        }
        | {
            type: 'cluster';
            count: number;
            lat: number;
            lng: number;
            bounds: { north: number; south: number; east: number; west: number };
            dominantType: SiteType;
            items: T[];
        };

    interface GeoJsonPolygonGeometry {
        type: 'Polygon' | 'MultiPolygon';
        coordinates: any;
    }

    interface SanitizeFindResult {
        find: Find | null;
        inlineImage: string | null;
        blockedImage: boolean;
    }

    interface BackupPayload {
        app?: string;
        version?: number;
        exportedAt?: string;
        sites: Site[] | null;
        finds: Find[] | null;
        tracks: Track[] | null;
        polygons?: FieldPolygon[] | null;
        siteMeta?: Record<string, SiteMeta> | null;
        inlinePhotos: Map<number | string, string>;
        blockedImages: number;
        skippedCount: number;
        emptyWarning: boolean;
    }

    interface NearestSiteResult {
        site: Site;
        index: number;
        distance: number;
        bearing: number;
        cardinal: string;
    }

    interface ModalOptions {
        title?: string;
        message?: string;
        tone?: 'info' | 'warn' | 'danger';
        okLabel?: string;
        confirmLabel?: string;
        cancelLabel?: string;
        danger?: boolean;
        initialFocusSelector?: string;
    }

    interface BackupStatus {
        unsavedCount: number;
        lastBackupAt: number | null;
    }

    /** normal = původní, large = výchozí, xl = do rukavic */
    type UiSize = 'normal' | 'large' | 'xl';

    interface AppSettings {
        uiSize: UiSize;
        theme: ThemeMode;
        hapticsEnabled: boolean;
        privateMode: boolean;
        pinEnabled: boolean;
        webAuthnEnabled: boolean;
        unsavedChangesCount: number;
        googleClientId?: string;
        webdavUrl?: string;
    }

    interface LockConfig {
        enabled: boolean;
        saltHex: string;
        hashHex: string;
        iterations: number;
        failedAttempts: number;
        lockedUntilMs: number;
        webauthnCredId: string;
    }

    interface MapMarkerEntry {
        name: string;
        marker: LeafletNS.CircleMarker;
        baseRadius: number;
        baseFill: number;
    }

    interface StorageStats {
        localChars: number;
        localBytes: number;
        localLimitChars: number;
        photoCount: number;
        photoBytes: number;
        trackCount: number;
        offlineRegionCount?: number;
        quotaBytes: number | null;
        usageBytes: number | null;
        idbAvailable: boolean;
    }

    interface AppState {
        sites: Site[];
        privateSites: Site[];
        siteMeta: Record<string, SiteMeta>;
        finds: Find[];
        tracks: Track[];
        polygons: FieldPolygon[];
        offlineRegions: OfflineRegion[];
        map: LeafletNS.Map | null;
        leafletLayers: Record<string, LeafletNS.TileLayer>;
        leafletOverlays: Record<string, LeafletNS.TileLayer>;
        activeMapLayerId: string;
        userMarker: LeafletNS.CircleMarker | null;
        accuracyCircle: LeafletNS.Circle | null;
        userAccuracy: number | null;
        gpsWatchId: number | null;
        gpsDesiredActive: boolean;
        gpsPausedByVisibility: boolean;
        gpsUserStopped: boolean;
        centerOnNextFix: boolean;
        markers: MapMarkerEntry[];
        savedTrackPolylines: LeafletNS.Polyline[];
        activeTrack: ActiveTrackState | null;
        activeTrackPolyline: LeafletNS.Polyline | null;
        activeTrackTimer: number | null;
        wakeLockSentinel: WakeLockSentinel | null;
        currentTheme: ThemeMode;
        backupStatus: BackupStatus;
        mapPrefs: MapPrefs;
        appSettings: AppSettings;
    }
}

declare module 'leaflet' {
    interface GridLayer {
        _tileCoordsToBounds(coords: Coords): LatLngBounds;
    }
    interface TileLayer {
        _tileCoordsToBounds(coords: Coords): LatLngBounds;
    }
}

export {};
