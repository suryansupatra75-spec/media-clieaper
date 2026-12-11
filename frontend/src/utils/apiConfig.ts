/**
 * API 配置管理器
 * 处理动态后端地址和端口配置
 */

export interface BackendServiceStatus {
  is_running?: boolean;
  port?: number;
  pid?: number | null;
  start_time?: number | null;
  crashed?: boolean;
  last_error?: string | null;
  error?: string | null;
}

export function isBackendCrashedStatus(status: BackendServiceStatus | null | undefined): boolean {
  if (!status || status.is_running) return false;
  return Boolean(status.crashed || status.last_error || status.error);
}

function extractCrashReason(payload: unknown): string | undefined {
  if (typeof payload === 'string' && payload.trim()) return payload.trim();
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of ['last_error', 'error', 'message']) {
      if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
        return (obj[key] as string).trim();
      }
    }
  }
  return undefined;
}

export const BACKEND_URL_STORAGE_KEY = 'autoclip_backend_url';
export const BACKEND_TOKEN_STORAGE_KEY = 'autoclip_backend_token';

export function isCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  return Boolean(
    cap?.isNativePlatform?.()
    || (cap?.getPlatform?.() && cap.getPlatform() !== 'web')
    || window.location?.protocol === 'capacitor:',
  );
}

export function normalizeBackendOrigin(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

function readStorage(key: string): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* ignore storage errors */
  }
}

function readBuildBackendUrl(): string {
  if (typeof __AUTOCLIP_BACKEND_URL__ === 'string' && __AUTOCLIP_BACKEND_URL__.trim()) {
    return __AUTOCLIP_BACKEND_URL__.trim();
  }
  const winUrl = typeof window !== 'undefined' ? (window as any).__AUTOCLIP_BACKEND_URL__ : undefined;
  return typeof winUrl === 'string' ? winUrl.trim() : '';
}

interface ApiConfig {
  baseUrl: string;
  port: number;
  isReady: boolean;
  crashed: boolean;
  lastError?: string;
  backendOrigin: string;
  accessToken: string;
  isCapacitor: boolean;
}

class ApiConfigManager {
  private static instance: ApiConfigManager;
  private config: ApiConfig = {
    baseUrl: '/api/v1',
    port: 0,
    isReady: false,
    crashed: false,
    backendOrigin: '',
    accessToken: '',
    isCapacitor: false,
  };
  private listeners: Array<(config: ApiConfig) => void> = [];

  private constructor() {
    this.initializeConfig();
  }

  static getInstance(): ApiConfigManager {
    if (!ApiConfigManager.instance) {
      ApiConfigManager.instance = new ApiConfigManager();
    }
    return ApiConfigManager.instance;
  }

  private isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).__TAURI__ || (window as any).__TAURI_INTERNALS__);
  }

  private async initializeConfig() {
    const capacitor = isCapacitorRuntime();
    // 检查是否在 Tauri 环境中
    if (this.isTauriRuntime()) {
      this.config = { ...this.config, isCapacitor: false };
      try {
        // 监听后端启动/崩溃事件
        const { listen } = await import('@tauri-apps/api/event');

        await listen('backend-started', (event: any) => {
          const backendStatus = event.payload;
          if (backendStatus && backendStatus.port) {
            this.updateFromPort(backendStatus.port);
          }
        });

        await listen('backend-crashed', (event: any) => {
          this.markCrashed(extractCrashReason(event?.payload));
        });

        await this.syncServiceStatus();

        // 尝试从全局变量获取配置
        if (!this.config.isReady && !this.config.crashed && (window as any).__BACKEND_BASE__) {
          const rawBase = String((window as any).__BACKEND_BASE__);
          this.updateConfig({
            baseUrl: rawBase,
            port: this.extractPortFromUrl(rawBase),
            isReady: true,
            crashed: false,
            lastError: undefined,
            backendOrigin: rawBase.replace(/\/api\/v1\/?$/, ''),
          });
        }
      } catch (error) {
        console.warn('无法初始化 Tauri 事件监听:', error);
      }
      return;
    }

    const storedOrigin = normalizeBackendOrigin(readStorage(BACKEND_URL_STORAGE_KEY));
    const envOrigin = normalizeBackendOrigin(readBuildBackendUrl());
    const effectiveOrigin = storedOrigin || envOrigin;
    const token = readStorage(BACKEND_TOKEN_STORAGE_KEY).trim();
    this.updateConfig({
      baseUrl: effectiveOrigin ? `${effectiveOrigin}/api/v1` : '/api/v1',
      port: effectiveOrigin ? this.extractPortFromUrl(effectiveOrigin) : 0,
      isReady: true,
      crashed: false,
      lastError: undefined,
      backendOrigin: effectiveOrigin,
      accessToken: token,
      isCapacitor: capacitor,
    });
  }

  /** Query current sidecar status from Tauri so early boot crashes are never missed. */
  async syncServiceStatus(): Promise<BackendServiceStatus | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const backendStatus = await invoke('get_service_status') as BackendServiceStatus | null;
      if (backendStatus?.is_running && backendStatus?.port) {
        this.updateFromPort(backendStatus.port);
      } else if (isBackendCrashedStatus(backendStatus)) {
        this.markCrashed(backendStatus?.last_error || backendStatus?.error || undefined);
      }
      return backendStatus ?? null;
    } catch (error) {
      console.warn('同步后端状态失败:', error);
      return null;
    }
  }

  markCrashed(reason?: string) {
    this.updateConfig({
      isReady: false,
      crashed: true,
      lastError: reason,
    });
  }

  private updateFromPort(port: number) {
    this.updateConfig({
      baseUrl: `http://127.0.0.1:${port}/api/v1`,
      port,
      isReady: true,
      crashed: false,
      lastError: undefined,
    });
  }

  private extractPortFromUrl(url: string): number {
    const match = url.match(/:(\d+)/);
    return match ? parseInt(match[1], 10) : 0;
  }

  private updateConfig(newConfig: Partial<ApiConfig>) {
    this.config = { ...this.config, ...newConfig };
    this.notifyListeners();
  }

  private notifyListeners() {
    // waitForReady 的监听器会在回调里把自己移除；直接 forEach 原数组会跳过后一个监听器，
    // 导致冷启动时排队的第 2、4… 个请求要等 30s 超时才发出（设置页打开慢就是这个原因）
    [...this.listeners].forEach(listener => listener(this.config));
  }

  /**
   * 获取当前 API 配置
   */
  getConfig(): ApiConfig {
    return { ...this.config };
  }

  /**
   * 获取 API 基础 URL
   */
  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  /**
   * 检查 API 是否就绪
   */
  isReady(): boolean {
    return this.config.isReady;
  }

  /**
   * 检查后端是否处于崩溃态
   */
  isCrashed(): boolean {
    return this.config.crashed;
  }

  getLastError(): string | undefined {
    return this.config.lastError;
  }

  /**
   * 添加配置变化监听器
   */
  addListener(listener: (config: ApiConfig) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index > -1) {
        this.listeners.splice(index, 1);
      }
    };
  }

  /**
   * 等待 API 就绪
   */
  async waitForReady(timeout: number = 30000, signal?: AbortSignal): Promise<boolean> {
    if (this.isReady()) {
      return true;
    }
    if (signal?.aborted) return false;

    return new Promise((resolve) => {
      const done = (ready: boolean) => {
        clearTimeout(timeoutId);
        removeListener();
        signal?.removeEventListener('abort', onAbort);
        resolve(ready);
      };
      const onAbort = () => done(false);
      const timeoutId = setTimeout(() => done(false), timeout);
      const removeListener = this.addListener((config) => {
        if (config.isReady) done(true);
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * 构建完整的 API URL
   */
  buildUrl(path: string): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${this.config.baseUrl}${normalizedPath}`;
  }

  isCapacitor(): boolean {
    return this.config.isCapacitor || isCapacitorRuntime();
  }

  getBackendOrigin(): string {
    if (this.config.backendOrigin) return this.config.backendOrigin;
    if (/^https?:\/\//i.test(this.config.baseUrl)) {
      return this.config.baseUrl.replace(/\/api\/v1\/?$/i, '');
    }
    return '';
  }

  hasConfiguredBackend(): boolean {
    return Boolean(this.getBackendOrigin());
  }

  getAccessToken(): string {
    return this.config.accessToken || '';
  }

  getAuthHeaders(): Record<string, string> {
    const token = this.getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  appendTokenToUrl(url: string): string {
    const token = this.getAccessToken();
    if (!token || !url) return url;
    const hashIdx = url.indexOf('#');
    const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const qIdx = withoutHash.indexOf('?');
    const pathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
    const search = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
    const params = new URLSearchParams(search);
    params.set('token', token);
    const qs = params.toString();
    return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
  }

  setBackendConnection(rawUrl: string, rawToken?: string): { baseUrl: string; backendOrigin: string; hasToken: boolean } {
    const trimmedUrl = String(rawUrl || '').trim();
    const origin = normalizeBackendOrigin(trimmedUrl);
    if (trimmedUrl && !origin) {
      throw new Error('Invalid backend URL');
    }
    const token = String(rawToken ?? this.config.accessToken ?? '').trim();
    writeStorage(BACKEND_URL_STORAGE_KEY, origin);
    writeStorage(BACKEND_TOKEN_STORAGE_KEY, token);

    const effectiveOrigin = origin || normalizeBackendOrigin(readBuildBackendUrl());
    const baseUrl = effectiveOrigin ? `${effectiveOrigin}/api/v1` : '/api/v1';
    this.updateConfig({
      baseUrl,
      port: effectiveOrigin ? this.extractPortFromUrl(effectiveOrigin) : 0,
      isReady: !this.isTauriRuntime() || this.config.isReady,
      crashed: false,
      lastError: undefined,
      backendOrigin: effectiveOrigin,
      accessToken: token,
      isCapacitor: isCapacitorRuntime(),
    });
    return { baseUrl, backendOrigin: effectiveOrigin, hasToken: Boolean(token) };
  }

  resetBackendConnection(): { baseUrl: string; backendOrigin: string } {
    writeStorage(BACKEND_URL_STORAGE_KEY, '');
    writeStorage(BACKEND_TOKEN_STORAGE_KEY, '');
    const envOrigin = normalizeBackendOrigin(readBuildBackendUrl());
    const baseUrl = envOrigin ? `${envOrigin}/api/v1` : '/api/v1';
    this.updateConfig({
      baseUrl,
      port: envOrigin ? this.extractPortFromUrl(envOrigin) : 0,
      isReady: !this.isTauriRuntime() || this.config.isReady,
      crashed: false,
      lastError: undefined,
      backendOrigin: envOrigin,
      accessToken: '',
      isCapacitor: isCapacitorRuntime(),
    });
    return { baseUrl, backendOrigin: envOrigin };
  }
}

// 导出单例实例
export const apiConfigManager = ApiConfigManager.getInstance();

// 导出便捷函数
export const isApiReady = () => apiConfigManager.isReady();
export const waitForApiReady = (timeout?: number) => apiConfigManager.waitForReady(timeout);
export const buildApiUrl = (path: string) => apiConfigManager.buildUrl(path);
export const getApiAuthHeaders = () => apiConfigManager.getAuthHeaders();
export const appendTokenToUrl = (url: string) => apiConfigManager.appendTokenToUrl(url);
