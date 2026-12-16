import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FingerprintReader, SampleFormat, DeviceConnected, DeviceDisconnected, SamplesAcquired, ErrorOccurred } from '@digitalpersona/devices';
import { BehaviorSubject, Subject } from 'rxjs';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class DigitalPersonaService implements OnDestroy {
  private http = inject(HttpClient);
  private ngZone = inject(NgZone);
  private reader!: FingerprintReader;

  public exeDomain = 'http://localhost:3000'; // Default
  public activeDeviceId: string | null = null;
  private pollTimer: any = null;
  private isCheckingConnection = false;
  private isCapturing = false;
  private hasInitialCheckCompleted = false;

  private statusSubject = new BehaviorSubject<string>('Initializing Reader...');
  public status$ = this.statusSubject.asObservable();

  private isConnectedSubject = new BehaviorSubject<boolean>(false);
  public isConnected$ = this.isConnectedSubject.asObservable();

  private sampleSubject = new Subject<string>();
  public sample$ = this.sampleSubject.asObservable();

  public get isConnected(): boolean {
    return this.isConnectedSubject.value;
  }

  private handleWindowFocus = () => {
    this.checkConnection();
  };

  private handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.checkConnection();
    }
  };

  constructor() {
    this.createReader();
    this.fetchExeDomain();
    this.initReader();
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.handleWindowFocus);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  public createReader() {
    if (this.reader) {
      try {
        this.reader.off('DeviceConnected');
        this.reader.off('DeviceDisconnected');
        this.reader.off('SamplesAcquired');
        this.reader.off('ErrorOccurred');
      } catch (e) {}
    }
    this.reader = new FingerprintReader();
    this.reader.on('DeviceConnected', this.onDeviceConnected.bind(this));
    this.reader.on('DeviceDisconnected', this.onDeviceDisconnected.bind(this));
    this.reader.on('SamplesAcquired', this.onSamplesAcquired.bind(this));
    this.reader.on('ErrorOccurred', this.onErrorOccurred.bind(this));
  }

  private fetchExeDomain() {
    this.http.get<{domain: string}>(`${environment.apiBaseUrl}/exe-domain`).subscribe({
      next: (res) => this.exeDomain = res.domain,
      error: () => console.warn('Could not fetch EXE domain')
    });
  }

  private initReader() {
    this.checkConnection();
    this.startPolling();
  }

  /**
   * Continuously monitors device connect AND disconnect every 2 seconds
   * so both plug-in and unplug are auto-detected across login, registration, and lock screens.
   */
  private startPolling() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(async () => {
      await this.checkConnection(true);
    }, 2000);
  }

  private stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private emitConnectionState(hasDevice: boolean, statusMsg: string, isBackgroundPoll: boolean) {
    const prevConnected = this.isConnectedSubject.value;
    const stateChanged = !this.hasInitialCheckCompleted || prevConnected !== hasDevice;
    this.hasInitialCheckCompleted = true;

    if (!hasDevice) {
      this.isCapturing = false;
    }

    this.ngZone.run(() => {
      if (prevConnected !== hasDevice) {
        this.isConnectedSubject.next(hasDevice);
      }
      // Update status when state changes, on explicit check, or when not actively scanning
      if (stateChanged || !isBackgroundPoll || !this.isCapturing) {
        if (this.statusSubject.value !== statusMsg && (!this.isCapturing || !hasDevice)) {
          this.statusSubject.next(statusMsg);
        }
      }
    });
  }

  public async checkConnection(isBackgroundPoll = false): Promise<boolean> {
    if (this.isCheckingConnection) {
      return this.isConnectedSubject.value;
    }
    this.isCheckingConnection = true;

    try {
      let devices: string[] = [];
      try {
        devices = await this.reader.enumerateDevices();
      } catch (firstErr) {
        // If connection failed (e.g. stale WebSdk port cached in sessionStorage after ADC service restart),
        // reset WebSdk configurator cache and retry once
        if (typeof window !== 'undefined') {
          if ((window as any).WebSdkCore?.configurator) {
            (window as any).WebSdkCore.configurator.m_port = null;
            (window as any).WebSdkCore.configurator.m_srp = null;
          }
          sessionStorage.removeItem('websdk');
          sessionStorage.removeItem('websdk.sessionId');
        }
        this.createReader();
        devices = await this.reader.enumerateDevices();
      }

      const hasDevice = Boolean(devices && devices.length > 0);
      this.activeDeviceId = hasDevice ? devices[0] : null;
      const statusMsg = hasDevice
        ? 'Device connected. Ready to scan.'
        : 'No fingerprint scanner detected. Please plug it in.';

      this.emitConnectionState(hasDevice, statusMsg, isBackgroundPoll);
      return hasDevice;
    } catch (err) {
      if (!isBackgroundPoll) {
        console.warn('Failed to communicate with DigitalPersona service:', err);
      }
      this.activeDeviceId = null;
      this.emitConnectionState(false, 'DigitalPersona service not found.', isBackgroundPoll);
      return false;
    } finally {
      this.isCheckingConnection = false;
    }
  }

  public async startCapture() {
    this.ngZone.run(() => this.statusSubject.next('Waiting for scanner...'));
    try {
      try {
        await this.reader.stopAcquisition();
      } catch (e) {}

      const targetDevice = this.activeDeviceId || '00000000-0000-0000-0000-000000000000';
      await this.reader.startAcquisition(SampleFormat.PngImage, targetDevice);
      this.isCapturing = true;
      this.ngZone.run(() => this.statusSubject.next('Ready to scan'));
    } catch (err: any) {
      console.error('Failed to start acquisition', err);
      this.isCapturing = false;
      this.ngZone.run(() => this.statusSubject.next('Error: Cannot start scanner.'));
      await this.checkConnection();
    }
  }

  public async stopCapture() {
    this.isCapturing = false;
    try {
      const targetDevice = this.activeDeviceId || '00000000-0000-0000-0000-000000000000';
      await this.reader.stopAcquisition(targetDevice);
      this.ngZone.run(() => {
        if (this.isConnectedSubject.value) {
          this.statusSubject.next('Device connected. Ready to scan.');
        }
      });
    } catch (err) {
      // Ignore stop errors when device is already stopped or unplugged
    }
  }

  private async onDeviceConnected(event: DeviceConnected) {
    console.log('Biometric scanner connected event:', event);
    await this.checkConnection();
  }

  private async onDeviceDisconnected(event: DeviceDisconnected) {
    console.log('Biometric scanner disconnected event:', event);
    this.isCapturing = false;
    await this.checkConnection();
  }

  private onSamplesAcquired(event: SamplesAcquired) {
    this.ngZone.run(() => {
      this.statusSubject.next('Sample acquired successfully!');
      if (event.samples && event.samples.length > 0) {
        const sample = event.samples[0];
        let base64Data: string = '';

        if (typeof sample === 'string') {
          base64Data = sample;
        } else if ((sample as any).Data) {
          base64Data = (sample as any).Data;
        } else if (sample instanceof Uint8Array) {
          base64Data = btoa(String.fromCharCode.apply(null, Array.from(sample)));
        } else {
          try {
            const bytes = new Uint8Array(sample as any);
            base64Data = btoa(String.fromCharCode.apply(null, Array.from(bytes)));
          } catch (e) {
            this.statusSubject.next('Error: Invalid sample format');
            return;
          }
        }
        this.sampleSubject.next(base64Data);
      } else {
        this.statusSubject.next('Error: No sample data received');
      }
    });
  }

  private onErrorOccurred(event: ErrorOccurred) {
    this.ngZone.run(() => {
      this.statusSubject.next('Scanner Error: ' + ((event as any).error?.message || (event as any).error));
    });
    this.checkConnection();
  }

  ngOnDestroy() {
    this.stopPolling();
    this.stopCapture();
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.handleWindowFocus);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (this.reader) {
      try {
        this.reader.off('DeviceConnected');
        this.reader.off('DeviceDisconnected');
        this.reader.off('SamplesAcquired');
        this.reader.off('ErrorOccurred');
      } catch (e) {}
    }
  }
}
