// Firebase Cloud Realtime Synchronization Engine
// Connects Sunday School classes across all servants' devices (phones, tablets, PCs)
// Provides instant cross-device data propagation via Firestore or Realtime Database with offline caching

import { FIREBASE_CONFIG, type FirebaseConfig } from '../config/firebase';

export { type FirebaseConfig };
export type CloudSyncStatus = 'connected' | 'connecting' | 'error' | 'not_configured';
export type CloudBackendType = 'firestore' | 'rtdb' | 'none';

type DataChangeListener = (key: string, data: unknown, senderName?: string) => void;
type GlobalChangeListener = (data: unknown) => void;
type StatusListener = (status: CloudSyncStatus, details?: string) => void;

const FIREBASE_CONFIG_STORAGE_KEY = 'pss_firebase_config_v1';

// Canonical section mapping between local storage keys and clean cloud document names
export const CANONICAL_SECTION_MAP: Record<string, string> = {
  pss_students_v3: 'students',
  students: 'students',
  pss_attendance_v2: 'attendance',
  attendance: 'attendance',
  pss_dars_ktab_v2: 'darsKtab',
  darsKtab: 'darsKtab',
  pss_mal3ab_v2: 'mal3ab',
  mal3ab: 'mal3ab',
  pss_summer_club_v2: 'summerClub',
  summerClub: 'summerClub',
  pss_summer_club_settings_v1: 'summerClubSettings',
  summerClubSettings: 'summerClubSettings',
  pss_confessions_v2: 'confessions',
  confessions: 'confessions',
  pss_custom_events_v2: 'customEvents',
  customEvents: 'customEvents',
  pss_visits_v2: 'visits',
  visits: 'visits',
  pss_point_settings_v1: 'pointSettings',
  pointSettings: 'pointSettings',
  pss_custom_points_v2: 'customPoints',
  customPoints: 'customPoints',
  pss_class_heroes_v2: 'classHeroes',
  classHeroes: 'classHeroes',
  pss_audit_logs_v2: 'auditLogs',
  auditLogs: 'auditLogs',
  pss_timer: 'timer',
  timer: 'timer',
  pss_announcements_v1: 'announcements',
  announcements: 'announcements',
  pss_shop_items_v1: 'shopItems',
  shopItems: 'shopItems',
  pss_shop_orders_v1: 'shopOrders',
  shopOrders: 'shopOrders',
  pss_mazamer_db_v1: 'mazamer',
  mazamer: 'mazamer',
  pss_mazamer_requests_v1: 'mazmourRequests',
  mazmourRequests: 'mazmourRequests',
  pss_boy_challenges_v1: 'challenges',
  challenges: 'challenges',
  pss_boy_quizzes_v1: 'quizzes',
  quizzes: 'quizzes',
  pss_boy_questions_v1: 'boyQuestions',
  boyQuestions: 'boyQuestions',
  pss_student_badges_v1: 'studentBadges',
  studentBadges: 'studentBadges',
  pss_boy_notifications_v1: 'boyNotifications',
  boyNotifications: 'boyNotifications',
  pss_boy_portal_settings_v1: 'boyPortalSettings',
  boyPortalSettings: 'boyPortalSettings',
};

export function normalizeSectionKey(key: string): string {
  return CANONICAL_SECTION_MAP[key] || key;
}

export const ARRAY_SECTIONS = new Set([
  'students',
  'attendance',
  'darsKtab',
  'mal3ab',
  'summerClub',
  'confessions',
  'customEvents',
  'visits',
  'customPoints',
  'classHeroes',
  'auditLogs',
  'classes',
  'users',
  'announcements',
  'shopItems',
  'shopOrders',
  'mazamer',
  'mazmourRequests',
  'challenges',
  'quizzes',
  'boyQuestions',
  'studentBadges',
  'boyNotifications',
]);

export function sanitizeSectionData<T = unknown>(sectionKey: string, rawData: unknown): T {
  const canonical = normalizeSectionKey(sectionKey);
  if (canonical === 'customEvents') {
    const list = Array.isArray(rawData) ? rawData : [];
    return list.map((ev: any) => ({
      ...ev,
      attendeeIds: Array.isArray(ev?.attendeeIds) ? ev.attendeeIds : [],
    })) as T;
  }
  if (ARRAY_SECTIONS.has(canonical)) {
    return (Array.isArray(rawData) ? rawData : []) as T;
  }
  return rawData as T;
}

export interface CloudDiagnosticInfo {
  status: CloudSyncStatus;
  message: string;
  backendType: CloudBackendType;
  projectId: string;
  databaseURL?: string;
  clientId: string;
  currentUser: string;
  lastSyncTime: number | null;
  errorDetails?: string;
  fixUrl?: string;
}

class FirebaseService {
  private config: FirebaseConfig | null = null;
  private app: any = null;
  private firestoreDb: any = null;
  private rtdbInstance: any = null;
  private backendType: CloudBackendType = 'none';
  private status: CloudSyncStatus = 'not_configured';
  private statusMessage = '';
  private statusListeners = new Set<StatusListener>();
  private activeSubscriptions = new Map<string, () => void>();
  private globalSubscriptions = new Map<string, () => void>();
  private initPromise: Promise<{ success: boolean; message: string; backend: CloudBackendType }> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private currentServantName = 'Servant';
  private currentUsername = 'servant';
  private clientId = '';
  private lastSyncTime: number | null = null;
  private lastErrorDetails = '';
  private fixUrl = '';

  constructor() {
    this.loadSavedConfig();
  }

  setServant(username: string, name: string) {
    this.currentUsername = username;
    this.currentServantName = name;
  }

  setClientId(id: string) {
    this.clientId = id;
  }

  getClientId(): string {
    return this.clientId;
  }

  getSavedConfig(): FirebaseConfig | null {
    return this.config;
  }

  isConfigured(): boolean {
    return Boolean(this.config?.projectId && this.config?.apiKey);
  }

  getAppInstance(): any {
    return this.app;
  }

  getBackendType(): CloudBackendType {
    return this.backendType;
  }

  getStatus(): { status: CloudSyncStatus; message: string; backendType: CloudBackendType } {
    return { status: this.status, message: this.statusMessage, backendType: this.backendType };
  }

  getDiagnosticInfo(): CloudDiagnosticInfo {
    return {
      status: this.status,
      message: this.statusMessage,
      backendType: this.backendType,
      projectId: this.config?.projectId || '',
      databaseURL: this.config?.databaseURL,
      clientId: this.clientId,
      currentUser: `${this.currentServantName} (${this.currentUsername})`,
      lastSyncTime: this.lastSyncTime,
      errorDetails: this.lastErrorDetails,
      fixUrl: this.fixUrl,
    };
  }

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status, this.statusMessage);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private updateStatus(status: CloudSyncStatus, message = '', errorDetails = '', fixUrl = '') {
    this.status = status;
    this.statusMessage = message;
    if (errorDetails) this.lastErrorDetails = errorDetails;
    if (fixUrl) this.fixUrl = fixUrl;

    this.statusListeners.forEach((l) => {
      try {
        l(status, message);
      } catch (err) {
        console.warn('Error in cloud status listener:', err);
      }
    });
  }

  private loadSavedConfig() {
    // 1. Direct configuration in src/config/firebase.ts (Primary & Recommended)
    if (FIREBASE_CONFIG && FIREBASE_CONFIG.projectId?.trim() && FIREBASE_CONFIG.apiKey?.trim()) {
      this.config = {
        apiKey: FIREBASE_CONFIG.apiKey.trim(),
        authDomain: FIREBASE_CONFIG.authDomain?.trim() || `${FIREBASE_CONFIG.projectId.trim()}.firebaseapp.com`,
        projectId: FIREBASE_CONFIG.projectId.trim(),
        storageBucket: FIREBASE_CONFIG.storageBucket?.trim() || `${FIREBASE_CONFIG.projectId.trim()}.appspot.com`,
        messagingSenderId: FIREBASE_CONFIG.messagingSenderId?.trim() || '',
        appId: FIREBASE_CONFIG.appId?.trim() || '',
        measurementId: FIREBASE_CONFIG.measurementId?.trim() || '',
        databaseURL: FIREBASE_CONFIG.databaseURL?.trim(),
      };
      return;
    }

    if (typeof window === 'undefined') return;

    // 2. Try Vite environment variables if available
    try {
      const env = (import.meta as any).env;
      if (env?.VITE_FIREBASE_PROJECT_ID && env?.VITE_FIREBASE_API_KEY) {
        this.config = {
          apiKey: env.VITE_FIREBASE_API_KEY,
          authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
          projectId: env.VITE_FIREBASE_PROJECT_ID,
          storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || `${env.VITE_FIREBASE_PROJECT_ID}.appspot.com`,
          messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
          appId: env.VITE_FIREBASE_APP_ID || '',
          measurementId: env.VITE_FIREBASE_MEASUREMENT_ID || '',
          databaseURL: env.VITE_FIREBASE_DATABASE_URL,
        };
        return;
      }
    } catch {
      // Safe fallback
    }

    // 3. Fallback to localStorage if previously saved
    try {
      const stored = localStorage.getItem(FIREBASE_CONFIG_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.projectId && parsed.apiKey) {
          this.config = parsed;
        }
      }
    } catch {
      // Ignore parse error
    }
  }

  async saveConfig(newConfig: FirebaseConfig): Promise<{ success: boolean; message: string }> {
    if (!newConfig.projectId || !newConfig.apiKey) {
      return { success: false, message: 'Both Project ID and API Key are required.' };
    }

    this.disconnect();

    this.config = {
      apiKey: newConfig.apiKey.trim(),
      authDomain: newConfig.authDomain?.trim() || `${newConfig.projectId.trim()}.firebaseapp.com`,
      projectId: newConfig.projectId.trim(),
      storageBucket: newConfig.storageBucket?.trim() || `${newConfig.projectId.trim()}.appspot.com`,
      messagingSenderId: newConfig.messagingSenderId?.trim() || '',
      appId: newConfig.appId?.trim() || '',
      measurementId: newConfig.measurementId?.trim() || '',
      databaseURL: newConfig.databaseURL?.trim(),
    };

    if (typeof window !== 'undefined') {
      localStorage.setItem(FIREBASE_CONFIG_STORAGE_KEY, JSON.stringify(this.config));
    }

    return await this.init(true);
  }

  clearConfig() {
    this.disconnect();
    this.config = null;
    if (typeof window !== 'undefined') {
      localStorage.removeItem(FIREBASE_CONFIG_STORAGE_KEY);
    }
    this.updateStatus('not_configured', 'Cloud database not configured. Operating in local mode.');
  }

  private disconnect() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    this.activeSubscriptions.forEach((unsub) => {
      try {
        unsub();
      } catch {}
    });
    this.activeSubscriptions.clear();

    this.globalSubscriptions.forEach((unsub) => {
      try {
        unsub();
      } catch {}
    });
    this.globalSubscriptions.clear();

    this.initPromise = null;
    this.app = null;
    this.firestoreDb = null;
    this.rtdbInstance = null;
    this.backendType = 'none';
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.backendType !== 'none') return true;
    const res = await this.init();
    return res.success && this.backendType !== 'none';
  }

  private scheduleAutoRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(async () => {
      if (this.status !== 'connected' && this.isConfigured()) {
        try {
          await this.init(true);
        } catch {
          // Auto retry continues in init
        }
      }
    }, 5000);
  }

  /**
   * Initializes Firebase using dynamic CDN import.
   * Tests Realtime Database first if databaseURL is configured,
   * falls back to Cloud Firestore, and provides actionable diagnostics
   * with automatic background retry every 5s.
   */
  async init(forceRefresh = false): Promise<{ success: boolean; message: string; backend: CloudBackendType }> {
    if (!this.config || !this.config.projectId) {
      this.updateStatus('not_configured', 'Firebase config missing');
      return { success: false, message: 'Firebase configuration is missing', backend: 'none' };
    }

    if (!forceRefresh && (this.firestoreDb || this.rtdbInstance) && this.backendType !== 'none') {
      return { success: true, message: `Connected to Firebase (${this.backendType})`, backend: this.backendType };
    }

    // Callers arriving mid-connection wait for the real result. Reporting "not connected yet"
    // would make startup code believe the cloud is empty and overwrite it with local data.
    if (this.initPromise) return this.initPromise;

    const attempt = this.connect(this.config);
    this.initPromise = attempt;
    try {
      return await attempt;
    } finally {
      if (this.initPromise === attempt) this.initPromise = null;
    }
  }

  private async connect(
    config: FirebaseConfig
  ): Promise<{ success: boolean; message: string; backend: CloudBackendType }> {
    this.updateStatus('connecting', 'Connecting to Google Firebase Cloud...');

    try {
      // Dynamic import of Firebase App from Google CDN
      // @ts-ignore
      const firebaseApp = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');

      const appName = `pss_${config.projectId}`;
      let app;
      try {
        app = firebaseApp.getApp(appName);
      } catch {
        app = firebaseApp.initializeApp(config, appName);
      }
      this.app = app;

      let rtdbError: any = null;
      let firestoreError: any = null;

      // Strategy 1: Prioritize Realtime Database if databaseURL is configured
      if (config.databaseURL) {
        try {
          // @ts-ignore
          const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
          const db = rtdb.getDatabase(app, config.databaseURL);
          this.rtdbInstance = db;

          // Probe RTDB (tests network + security rules)
          const pingRef = rtdb.ref(db, 'system/ping');
          await rtdb.get(pingRef);

          this.backendType = 'rtdb';
          this.lastSyncTime = Date.now();
          if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
          }
          this.updateStatus('connected', 'Live 24/7 Cloud Sync Active (Firebase Realtime Database)');
          return { success: true, message: 'Connected successfully to Firebase Realtime Database!', backend: 'rtdb' };
        } catch (rtdbErr: any) {
          rtdbError = rtdbErr;
          console.warn('Realtime Database probe check result:', rtdbErr?.message || rtdbErr);
        }
      }

      // Strategy 2: Attempt Cloud Firestore
      try {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const db = firestore.getFirestore(app);
        this.firestoreDb = db;

        // Fast probe to verify Firestore is enabled and rules allow read
        const probeDoc = firestore.doc(db, 'system', 'ping');
        await firestore.getDoc(probeDoc);

        this.backendType = 'firestore';
        this.lastSyncTime = Date.now();
        if (this.retryTimer) {
          clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
        this.updateStatus('connected', 'Live 24/7 Cloud Sync Active (Cloud Firestore)');
        return { success: true, message: 'Connected successfully to Firebase Cloud Firestore!', backend: 'firestore' };
      } catch (err: any) {
        firestoreError = err;
        console.warn('Firestore probe check result:', err?.message || err);
      }

      // If we got here, neither database is accessible
      const projectId = config.projectId;

      const isRtdbPermissionDenied =
        Boolean(rtdbError?.message && (
          rtdbError.message.includes('Permission denied') ||
          rtdbError.message.includes('PERMISSION_DENIED') ||
          rtdbError.code === 'PERMISSION_DENIED'
        ));

      // Extract RTDB database name (e.g. pope-saweros-system-default-rtdb)
      let rtdbName = `${projectId}-default-rtdb`;
      if (config.databaseURL) {
        const match = config.databaseURL.match(/https:\/\/([^.]+)\./);
        if (match && match[1]) rtdbName = match[1];
      }

      const rtdbRulesUrl = `https://console.firebase.google.com/project/${projectId}/database/${rtdbName}/rules`;
      const firestoreConsoleUrl = `https://console.firebase.google.com/project/${projectId}/firestore`;

      let userFriendlyMessage = 'Firebase database setup required in Firebase Console.';
      let fixUrl = firestoreConsoleUrl;
      const errorDetails = rtdbError?.message || firestoreError?.message || 'Database connection denied';

      if (isRtdbPermissionDenied) {
        userFriendlyMessage = `Firebase Realtime Database is locked. Open Firebase Console -> Realtime Database -> Rules and set ".read": true, ".write": true to enable 24/7 live sync across all servants.`;
        fixUrl = rtdbRulesUrl;
      } else if (firestoreError?.message?.includes('has not been used') || firestoreError?.message?.includes('disabled')) {
        userFriendlyMessage = `Cloud database setup needed. Open Firebase Console -> Realtime Database -> Rules and allow read/write.`;
        fixUrl = rtdbRulesUrl;
      }

      this.updateStatus('error', userFriendlyMessage, errorDetails, fixUrl);
      // Auto-schedule background retry so as soon as rules are published, it connects instantly!
      this.scheduleAutoRetry();
      return { success: false, message: userFriendlyMessage, backend: 'none' };
    } catch (err: any) {
      console.warn('Firebase initialization error:', err);
      const errMsg = err?.message || 'Failed to initialize Firebase.';
      this.updateStatus('error', errMsg, errMsg);
      this.scheduleAutoRetry();
      return { success: false, message: errMsg, backend: 'none' };
    }
  }

  /**
   * Diagnostic connection test run on-demand by the user
   */
  async testConnection(): Promise<{
    success: boolean;
    backend: CloudBackendType;
    message: string;
    details?: string;
    fixUrl?: string;
  }> {
    const res = await this.init(true);
    return {
      success: res.success,
      backend: res.backend,
      message: res.message,
      details: this.lastErrorDetails,
      fixUrl: this.fixUrl,
    };
  }

  /**
   * Save a specific section for a class (e.g. attendance, students)
   * Broadcasts to Cloud Firestore or Realtime Database.
   * Includes sender clientId so that the sending device ignores self-echo,
   * but other devices logged into the SAME user account sync instantly!
   */
  async saveClassSection(classId: string, sectionKey: string, data: unknown, messageId?: string): Promise<void> {
    if (!this.isConfigured()) return;
    await this.ensureInitialized();
    if (this.backendType === 'none') return;

    const canonicalKey = normalizeSectionKey(sectionKey);

    const rawPayload = {
      data,
      updatedAt: Date.now(),
      updatedBy: this.currentUsername,
      updatedByName: this.currentServantName,
      clientId: this.clientId,
      messageId: messageId || `sync_${canonicalKey}_${Date.now()}`,
    };

    // Sanitize to remove any undefined properties which cause Firebase RTDB/Firestore to reject
    const payload = JSON.parse(JSON.stringify(rawPayload));

    try {
      if (this.backendType === 'firestore' && this.firestoreDb) {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const docRef = firestore.doc(this.firestoreDb, 'classes', classId, 'sections', canonicalKey);
        await firestore.setDoc(docRef, payload);
        this.lastSyncTime = Date.now();
        return;
      }

      if (this.backendType === 'rtdb' && this.rtdbInstance) {
        // @ts-ignore
        const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
        const ref = rtdb.ref(this.rtdbInstance, `classes/${classId}/sections/${canonicalKey}`);
        await rtdb.set(ref, payload);
        this.lastSyncTime = Date.now();
        return;
      }
    } catch (err: any) {
      console.warn(`Failed to save cloud section [${classId}/${canonicalKey}]:`, err);
    }
  }

  /**
   * Fetch a specific section for a class. Returns null when it is missing or could not be read.
   */
  async getClassSection<T>(classId: string, sectionKey: string): Promise<T | null> {
    return (await this.readClassSection<T>(classId, sectionKey)).data;
  }

  /**
   * Reads a class section, telling "not in the cloud" (ok, data null) apart from
   * "could not be read" (not ok), so callers never treat a failed read as empty data.
   */
  async readClassSection<T>(classId: string, sectionKey: string): Promise<{ ok: boolean; data: T | null }> {
    if (!this.isConfigured()) return { ok: false, data: null };
    await this.ensureInitialized();
    if (this.backendType === 'none') return { ok: false, data: null };

    // Canonical document first, then the legacy raw-key document if there is one
    const canonicalKey = normalizeSectionKey(sectionKey);
    const candidateKeys = canonicalKey === sectionKey ? [canonicalKey] : [canonicalKey, sectionKey];

    try {
      for (const key of candidateKeys) {
        let payload: any = null;
        if (this.backendType === 'firestore' && this.firestoreDb) {
          // @ts-ignore
          const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
          const snapshot = await firestore.getDoc(firestore.doc(this.firestoreDb, 'classes', classId, 'sections', key));
          if (snapshot.exists()) payload = snapshot.data();
        } else if (this.backendType === 'rtdb' && this.rtdbInstance) {
          // @ts-ignore
          const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
          const snapshot = await rtdb.get(rtdb.ref(this.rtdbInstance, `classes/${classId}/sections/${key}`));
          if (snapshot.exists()) payload = snapshot.val();
        }

        if (payload) {
          this.lastSyncTime = Date.now();
          return { ok: true, data: sanitizeSectionData<T>(canonicalKey, payload.data) ?? null };
        }
      }
      return { ok: true, data: null };
    } catch (err) {
      console.warn(`Failed to fetch cloud section [${classId}/${canonicalKey}]:`, err);
      return { ok: false, data: null };
    }
  }

  /**
   * Save global dataset (e.g. classes, users)
   */
  async saveGlobal(key: 'classes' | 'users', data: unknown): Promise<void> {
    if (!this.isConfigured()) return;
    await this.ensureInitialized();
    if (this.backendType === 'none') return;

    const rawPayload = {
      data,
      updatedAt: Date.now(),
      updatedBy: this.currentUsername,
      updatedByName: this.currentServantName,
      clientId: this.clientId,
      messageId: `global_${key}_${Date.now()}`,
    };
    const payload = JSON.parse(JSON.stringify(rawPayload));

    try {
      if (this.backendType === 'firestore' && this.firestoreDb) {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const docRef = firestore.doc(this.firestoreDb, 'global', key);
        await firestore.setDoc(docRef, payload);
        this.lastSyncTime = Date.now();
        return;
      }

      if (this.backendType === 'rtdb' && this.rtdbInstance) {
        // @ts-ignore
        const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
        const ref = rtdb.ref(this.rtdbInstance, `global/${key}`);
        await rtdb.set(ref, payload);
        this.lastSyncTime = Date.now();
        return;
      }
    } catch (err) {
      console.warn(`Failed to save global cloud document [${key}]:`, err);
    }
  }

  /**
   * Fetch global dataset (e.g. classes, users)
   */
  async getGlobal<T>(key: 'classes' | 'users'): Promise<T | null> {
    if (!this.isConfigured()) return null;
    await this.ensureInitialized();
    if (this.backendType === 'none') return null;

    try {
      if (this.backendType === 'firestore' && this.firestoreDb) {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const docRef = firestore.doc(this.firestoreDb, 'global', key);
        const snapshot = await firestore.getDoc(docRef);
        if (snapshot.exists()) {
          const val = snapshot.data();
          this.lastSyncTime = Date.now();
          return (val?.data as T) ?? null;
        }
        return null;
      }

      if (this.backendType === 'rtdb' && this.rtdbInstance) {
        // @ts-ignore
        const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
        const ref = rtdb.ref(this.rtdbInstance, `global/${key}`);
        const snap = await rtdb.get(ref);
        if (snap.exists()) {
          const val = snap.val();
          this.lastSyncTime = Date.now();
          return (val?.data as T) ?? null;
        }
        return null;
      }
    } catch (err) {
      console.warn(`Failed to fetch global cloud document [${key}]:`, err);
    }
    return null;
  }

  /**
   * Subscribes to real-time changes on all sections of a class.
   * CRITICAL FIX: Only ignores updates if dataObj.clientId === this.clientId.
   * Allows real-time sync across devices logged into the SAME user account!
   */
  async subscribeToClass(classId: string, callback: DataChangeListener): Promise<() => void> {
    if (!this.isConfigured()) {
      return () => {};
    }

    if (this.activeSubscriptions.has(classId)) {
      const unsub = this.activeSubscriptions.get(classId);
      if (unsub) {
        try { unsub(); } catch {}
      }
      this.activeSubscriptions.delete(classId);
    }

    // Ensure connection is initialized
    await this.ensureInitialized();
    if (this.backendType === 'none') {
      return () => {};
    }

    try {
      if (this.backendType === 'firestore' && this.firestoreDb) {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const collRef = firestore.collection(this.firestoreDb, 'classes', classId, 'sections');

        const unsubscribe = firestore.onSnapshot(
          collRef,
          (querySnapshot: any) => {
            querySnapshot.docChanges().forEach((change: any) => {
              if (change.type === 'added' || change.type === 'modified') {
                const docId = change.doc.id;
                const dataObj = change.doc.data();

                // Legacy raw-key copies are never updated; applying them would undo newer edits
                if (normalizeSectionKey(docId) !== docId) return;

                // Only ignore if the change was published by THIS exact browser tab
                if (dataObj.clientId && this.clientId && dataObj.clientId === this.clientId) {
                  return;
                }

                this.lastSyncTime = Date.now();
                const safeData = sanitizeSectionData(docId, dataObj.data);
                callback(docId, safeData, dataObj.updatedByName || dataObj.updatedBy);
              }
            });
          },
          (error: any) => {
            console.warn(`Firestore class subscription error for [${classId}]:`, error);
            this.updateStatus(
              'error',
              'Cloud sync interrupted. Check Firebase rules & connection.',
              error?.message
            );
          }
        );

        this.activeSubscriptions.set(classId, unsubscribe);
        return () => {
          unsubscribe();
          this.activeSubscriptions.delete(classId);
        };
      }

      if (this.backendType === 'rtdb' && this.rtdbInstance) {
        // @ts-ignore
        const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
        const sectionsRef = rtdb.ref(this.rtdbInstance, `classes/${classId}/sections`);

        const handleData = (snapshot: any) => {
          const docId = snapshot.key;
          const dataObj = snapshot.val();
          if (!dataObj) return;

          // Legacy raw-key copies are never updated; applying them would undo newer edits
          if (normalizeSectionKey(docId) !== docId) return;

          // Only ignore if the change was published by THIS exact browser tab
          if (dataObj.clientId && this.clientId && dataObj.clientId === this.clientId) {
            return;
          }

          this.lastSyncTime = Date.now();
          const safeData = sanitizeSectionData(docId, dataObj.data);
          callback(docId, safeData, dataObj.updatedByName || dataObj.updatedBy);
        };

        const unsubChanged = rtdb.onChildChanged(sectionsRef, handleData);
        const unsubAdded = rtdb.onChildAdded(sectionsRef, handleData);

        const unsubscribe = () => {
          unsubChanged();
          unsubAdded();
        };

        this.activeSubscriptions.set(classId, unsubscribe);
        return () => {
          unsubscribe();
          this.activeSubscriptions.delete(classId);
        };
      }
    } catch (err: any) {
      console.warn('Failed to start class subscription:', err);
    }
    return () => {};
  }

  /**
   * Subscribes to real-time changes on global data (users or classes)
   */
  async subscribeToGlobal(key: 'classes' | 'users', callback: GlobalChangeListener): Promise<() => void> {
    if (!this.isConfigured()) {
      return () => {};
    }

    if (this.globalSubscriptions.has(key)) {
      const unsub = this.globalSubscriptions.get(key);
      if (unsub) {
        try { unsub(); } catch {}
      }
      this.globalSubscriptions.delete(key);
    }

    await this.ensureInitialized();
    if (this.backendType === 'none') {
      return () => {};
    }

    try {
      if (this.backendType === 'firestore' && this.firestoreDb) {
        // @ts-ignore
        const firestore = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const docRef = firestore.doc(this.firestoreDb, 'global', key);

        const unsubscribe = firestore.onSnapshot(
          docRef,
          (snapshot: any) => {
            if (snapshot.exists()) {
              const dataObj = snapshot.data();
              if (dataObj.clientId && this.clientId && dataObj.clientId === this.clientId) {
                return;
              }
              this.lastSyncTime = Date.now();
              const safeData = sanitizeSectionData(key, dataObj.data);
              callback(safeData);
            }
          },
          (error: any) => {
            console.warn(`Firestore global subscription error for [${key}]:`, error);
          }
        );

        this.globalSubscriptions.set(key, unsubscribe);
        return () => {
          unsubscribe();
          this.globalSubscriptions.delete(key);
        };
      }

      if (this.backendType === 'rtdb' && this.rtdbInstance) {
        // @ts-ignore
        const rtdb = await import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js');
        const ref = rtdb.ref(this.rtdbInstance, `global/${key}`);

        const unsubscribe = rtdb.onValue(ref, (snapshot: any) => {
          if (snapshot.exists()) {
            const dataObj = snapshot.val();
            if (dataObj.clientId && this.clientId && dataObj.clientId === this.clientId) {
              return;
            }
            this.lastSyncTime = Date.now();
            const safeData = sanitizeSectionData(key, dataObj.data);
            callback(safeData);
          }
        });

        this.globalSubscriptions.set(key, unsubscribe);
        return () => {
          unsubscribe();
          this.globalSubscriptions.delete(key);
        };
      }
    } catch (err: any) {
      console.warn(`Failed to start global subscription for [${key}]:`, err);
    }
    return () => {};
  }

  /**
   * Upload all local class data and global users/classes to Firebase Cloud in one go
   */
  async uploadLocalDataToCloud(
    classId: string,
    localSnapshot: {
      classes?: unknown[];
      users?: unknown[];
      sections: Record<string, unknown>;
    }
  ): Promise<{ success: boolean; count: number; message: string }> {
    const initRes = await this.init();
    if (!initRes.success) {
      return { success: false, count: 0, message: initRes.message };
    }

    try {
      let count = 0;
      // 1. Upload classes
      if (localSnapshot.classes && localSnapshot.classes.length > 0) {
        await this.saveGlobal('classes', localSnapshot.classes);
        count++;
      }

      // 2. Upload users
      if (localSnapshot.users && localSnapshot.users.length > 0) {
        await this.saveGlobal('users', localSnapshot.users);
        count++;
      }

      // 3. Upload all class sections under canonical keys
      for (const [key, value] of Object.entries(localSnapshot.sections)) {
        if (value !== undefined && value !== null) {
          const canonical = normalizeSectionKey(key);
          await this.saveClassSection(classId, canonical, value);
          count++;
        }
      }

      return {
        success: true,
        count,
        message: `Successfully uploaded ${count} data categories to Firebase Cloud! All other devices (phones, laptops) will now load this data immediately.`,
      };
    } catch (err: any) {
      return {
        success: false,
        count: 0,
        message: err?.message || 'Failed to upload local data to cloud',
      };
    }
  }
}

export const cloudSync = new FirebaseService();
