import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { environment } from '../../environments/environment';

export interface ClientSystemInfo {
  macAddress: string;
  ipAddress: string;
  hostname: string;
  os: string;
  machineId: string;
  agentVersion: string;
  timestamp: string;
  isMock: boolean;
}

const NG_MESSAGE_SOCKET_PORT_KEY = 'ng_message_socket_port';

@Injectable({
  providedIn: 'root'
})
export class NgMessageSocketService implements OnDestroy {
  private ngZone = inject(NgZone);

  private readonly agentHost = ((environment as any).ngMessageSocketHost || 'http://localhost').replace(/\/+$/, '');
  private _port: number = this.resolveInitialPort();
  public readonly downloadUrl = `${environment.biometricApiUrl}/downloads/ng-message-socket.exe`;

  // Mockup fallback enabled while the Java/.NET ng-message-socket agent is under development
  public useMockupFallback = true;

  get port(): number {
    return this._port;
  }

  get agentBaseUrl(): string {
    return `${this.agentHost}:${this._port}`;
  }

  private resolveInitialPort(): number {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(NG_MESSAGE_SOCKET_PORT_KEY) : null;
      const parsedSaved = saved ? Number(saved) : NaN;
      if (Number.isInteger(parsedSaved) && parsedSaved >= 1 && parsedSaved <= 65535) {
        return parsedSaved;
      }
    } catch {}
    const envPort = Number((environment as any).ngMessageSocketPort);
    return Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : 9090;
  }

  /**
   * Updates the ng-message-socket port at runtime (persisted in localStorage) and re-checks connection.
   */
  public setPort(port: number): void {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid port number. Port must be between 1 and 65535.');
    }
    this._port = port;
    try {
      localStorage.setItem(NG_MESSAGE_SOCKET_PORT_KEY, String(port));
    } catch {}
    this.checkConnection();
  }

  /**
   * Resets runtime port override back to environment.ngMessageSocketPort.
   */
  public resetPort(): void {
    try {
      localStorage.removeItem(NG_MESSAGE_SOCKET_PORT_KEY);
    } catch {}
    this._port = this.resolveInitialPort();
    this.checkConnection();
  }

  private isConnectedSubject = new BehaviorSubject<boolean>(false);
  public readonly isConnected$ = this.isConnectedSubject.asObservable();

  private systemInfoSubject = new BehaviorSubject<ClientSystemInfo | null>(null);
  public readonly systemInfo$ = this.systemInfoSubject.asObservable();

  private pollTimer: any = null;
  private isChecking = false;

  private readonly handleWindowFocus = () => {
    this.checkConnection(true);
  };

  private readonly handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.checkConnection(true);
    }
  };

  constructor() {
    this.checkConnection(true);
    this.startPolling();
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.handleWindowFocus);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  get isConnected(): boolean {
    return this.isConnectedSubject.value;
  }

  get lastSystemInfo(): ClientSystemInfo | null {
    return this.systemInfoSubject.value;
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.checkConnection(true);
    }, 3000);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * Checks whether the local ng-message-socket Java/.NET background agent is running.
   */
  public async checkConnection(isBackgroundPoll = false): Promise<boolean> {
    if (this.isChecking) {
      return this.isConnectedSubject.value;
    }
    this.isChecking = true;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1500);

    try {
      const response = await fetch(`${this.agentBaseUrl}/health`, {
        method: 'GET',
        signal: controller.signal
      });
      const connected = response.ok;
      this.ngZone.run(() => {
        if (this.isConnectedSubject.value !== connected) {
          this.isConnectedSubject.next(connected);
        }
      });
      return connected;
    } catch {
      if (!isBackgroundPoll) {
        console.warn('⚠️ [ng-message-socket] Local client agent not reachable at', this.agentBaseUrl);
      }
      this.ngZone.run(() => {
        if (this.isConnectedSubject.value !== false) {
          this.isConnectedSubject.next(false);
        }
      });
      return false;
    } finally {
      clearTimeout(timeoutId);
      this.isChecking = false;
    }
  }

  /**
   * Calls the local ng-message-socket service to retrieve client system JSON data
   * (MAC address, IP address, hostname, OS, machine ID).
   * Falls back to a mockup JSON payload while the desktop agent is under development.
   */
  public async getSystemInfo(): Promise<ClientSystemInfo> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);

    try {
      const response = await fetch(`${this.agentBaseUrl}/system-info`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal
      });

      if (response.ok) {
        const data = await response.json();
        const info: ClientSystemInfo = {
          macAddress: data.macAddress || data.mac || 'UNKNOWN',
          ipAddress: data.ipAddress || data.ip || '127.0.0.1',
          hostname: data.hostname || data.hostName || 'CLIENT-PC',
          os: data.os || data.platform || navigator.platform || 'Windows',
          machineId: data.machineId || data.uuid || 'UNKNOWN-MACHINE',
          agentVersion: data.agentVersion || data.version || '1.0.0',
          timestamp: data.timestamp || new Date().toISOString(),
          isMock: false
        };
        this.ngZone.run(() => {
          this.isConnectedSubject.next(true);
          this.systemInfoSubject.next(info);
        });
        return info;
      }
    } catch {
      // Agent not reachable yet — use mockup below if enabled
    } finally {
      clearTimeout(timeoutId);
    }

    if (!this.useMockupFallback) {
      throw new Error('ng-message-socket agent is not running. Please download and install ng-message-socket.');
    }

    // Simulated async wait for mockup JSON response
    await new Promise(resolve => setTimeout(resolve, 250));

    const mockInfo: ClientSystemInfo = {
      macAddress: '00:1A:2B:3C:4D:5E',
      ipAddress: '192.168.1.105',
      hostname: 'NG-CLIENT-WORKSTATION',
      os: typeof navigator !== 'undefined' ? (navigator.platform || 'Win32') : 'Win32',
      machineId: 'MOCK-MACHINE-9F8E7D6C',
      agentVersion: '1.0.0-mock',
      timestamp: new Date().toISOString(),
      isMock: true
    };

    this.ngZone.run(() => {
      this.systemInfoSubject.next(mockInfo);
    });

    return mockInfo;
  }

  ngOnDestroy(): void {
    this.stopPolling();
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.handleWindowFocus);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}

