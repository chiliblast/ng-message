import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { BehaviorSubject, Subscription, firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { ToastService } from './toast.service';
import { DigitalPersonaService } from './digital-persona.service';
import { DigitalPersonaFaceService } from './digital-persona-face.service';
import { environment } from '../../environments/environment';

const SCREEN_LOCK_STORAGE_KEY = 'ng_message_screen_locked';
const SCREEN_LOCK_CHANNEL = 'ng-message-screen-lock';

export interface UnlockNotification {
  message: string;
  type: 'info' | 'success' | 'error' | 'warning';
}

export interface UnlockBiometricInfo {
  hasFace: boolean;
  hasFingerprint: boolean;
  requiresBiometric: boolean;
  fingerprintEnrolledAt?: string | null;
  faceEnrolledAt?: string | null;
}

@Injectable({
  providedIn: 'root'
})
export class ScreenLockService implements OnDestroy {
  private ngZone = inject(NgZone);
  private authService = inject(AuthService);
  private toastService = inject(ToastService);
  public dpService = inject(DigitalPersonaService);
  public faceService = inject(DigitalPersonaFaceService);

  // Download URL for HID Authentication Device Client Setup from server-java-ant
  public readonly adcDownloadUrl = `${environment.biometricApiUrl}/downloads/HID%20Authentication%20Device%20Client.exe`;

  private isLockedSubject = new BehaviorSubject<boolean>(this.readInitialState());
  public readonly isLocked$ = this.isLockedSubject.asObservable();

  // 3-Option Unlock Screen State
  public isUnlockPromptVisible = false;
  public unlockUsername = '';
  public unlockPassword = '';
  public showUnlockPassword = false;
  public unlockAuthMethod: 'password' | 'fingerprint' | 'face' = 'password';
  public unlockBiometricInfo: UnlockBiometricInfo | null = null;
  public unlockNotification: UnlockNotification | null = null;
  public loading = false;
  public isScanning = false;
  public faceStatus = 'Ready';
  public isMirrored = true;
  public faceVerified = false;
  public lastCapturedLength = 0;

  private broadcastChannel: BroadcastChannel | null = null;
  private dpConnectSub?: Subscription;
  private dpSampleSub?: Subscription;
  private faceSampleSub?: Subscription;
  private faceStatusSub?: Subscription;

  // Callback registered by ScreenLockOverlayComponent to access camera DOM elements
  private faceElementsProvider: (() => {
    videoEl?: HTMLVideoElement;
    captureCanvas?: HTMLCanvasElement;
    displayCanvas?: HTMLCanvasElement;
  }) | null = null;

  private readonly handleStorageEvent = (event: StorageEvent) => {
    if (event.key === SCREEN_LOCK_STORAGE_KEY) {
      const locked = event.newValue === 'true';
      this.ngZone.run(() => this.applyExternalLockState(locked));
    }
  };

  private readonly handleWindowSync = () => {
    const locked = this.readInitialState();
    if (this.isLockedSubject.value !== locked) {
      this.ngZone.run(() => this.applyExternalLockState(locked));
    }
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.handleStorageEvent);
      window.addEventListener('focus', this.handleWindowSync);
      document.addEventListener('visibilitychange', this.handleWindowSync);

      if ('BroadcastChannel' in window) {
        try {
          this.broadcastChannel = new BroadcastChannel(SCREEN_LOCK_CHANNEL);
          this.broadcastChannel.onmessage = (event: MessageEvent) => {
            if (event.data && typeof event.data.locked === 'boolean') {
              const locked = event.data.locked;
              this.ngZone.run(() => this.applyExternalLockState(locked));
            }
          };
        } catch (e) {
          console.warn('BroadcastChannel not available for screen lock sync:', e);
        }
      }
    }

    // Initialize state if window opened/reloaded while locked
    if (this.isLockedSubject.value && !this.isDualScreenWindow()) {
      this.prepareUnlockPromptState(true);
    }

    // Listen for fingerprint scanner disconnect during lock screen scan
    this.dpConnectSub = this.dpService.isConnected$.subscribe(connected => {
      if (!connected && this.isLocked && this.isScanning && this.unlockAuthMethod === 'fingerprint') {
        this.isScanning = false;
        this.dpService.stopCapture();
        this.showUnlockNotify('Biometric device was disconnected during scan.', 'error');
      }
    });

    // Listen for captured fingerprint sample during lock screen scan
    this.dpSampleSub = this.dpService.sample$.subscribe(base64Image => {
      if (this.isLocked && this.isScanning && this.unlockAuthMethod === 'fingerprint') {
        this.onUnlockSampleCaptured(base64Image, 'fingerprint');
      }
    });

    // Listen for captured face sample during lock screen scan
    this.faceSampleSub = this.faceService.faceSample$.subscribe(base64Image => {
      if (this.isLocked && this.isScanning && this.unlockAuthMethod === 'face') {
        this.onUnlockSampleCaptured(base64Image, 'face');
      }
    });

    // Listen for face scan status updates
    this.faceStatusSub = this.faceService.status$.subscribe(status => {
      this.faceStatus = status;
    });
  }

  get isLocked(): boolean {
    return this.isLockedSubject.value;
  }

  get shouldShowLockOverlay(): boolean {
    return this.isLocked && !!this.authService.currentUserValue;
  }

  public isDualScreenWindow(): boolean {
    if (typeof window === 'undefined') return false;
    return (
      window.name.startsWith('DualScreenHome') ||
      window.location.pathname.includes('home-standalone')
    );
  }

  public registerFaceElementsProvider(
    provider: (() => {
      videoEl?: HTMLVideoElement;
      captureCanvas?: HTMLCanvasElement;
      displayCanvas?: HTMLCanvasElement;
    }) | null
  ): void {
    this.faceElementsProvider = provider;
  }

  // =========================================================================
  // LOCK / UNLOCK CONTROLS
  // =========================================================================

  public lock(): void {
    this.lockScreen();
  }

  public lockScreen(): void {
    this.prepareUnlockPromptState(true);
    this.setLockState(true);
    this.dpService.checkConnection();
    this.checkUnlockUserBiometrics();
  }

  public unlock(): void {
    this.isUnlockPromptVisible = false;
    this.isScanning = false;
    this.faceVerified = false;
    this.loading = false;
    this.unlockPassword = '';
    this.unlockNotification = null;
    this.dpService.stopCapture();
    this.faceService.stopCapture();
    this.setLockState(false);
  }

  public showUnlockPrompt(): void {
    if (this.isDualScreenWindow()) return;
    this.isUnlockPromptVisible = true;
    if (!this.unlockUsername) {
      this.unlockUsername = this.getCurrentUsername();
    }
    this.dpService.checkConnection();
    this.checkUnlockUserBiometrics();
  }

  public cancelUnlock(): void {
    this.isUnlockPromptVisible = false;
    this.unlockNotification = null;
    this.cancelScan(false);
  }

  public toggleUnlockPasswordVisibility(): void {
    this.showUnlockPassword = !this.showUnlockPassword;
  }

  public toggleMirror(): void {
    this.isMirrored = !this.isMirrored;
    this.faceService.setMirror(this.isMirrored);
  }

  public setUnlockAuthMethod(method: 'password' | 'fingerprint' | 'face'): void {
    if (this.unlockAuthMethod === method) return;
    if (this.isScanning) {
      this.cancelScan(false);
    }
    this.unlockAuthMethod = method;
    this.unlockNotification = null;
  }

  public async checkUnlockUserBiometrics(): Promise<void> {
    const trimmed = this.unlockUsername?.trim();
    if (!trimmed) {
      this.unlockBiometricInfo = null;
      return;
    }

    try {
      const info = await firstValueFrom(this.authService.getUserBiometrics(trimmed));
      this.unlockBiometricInfo = info;
      const hasFace = !!(info && info.hasFace);
      const hasFingerprint = !!(info && info.hasFingerprint);

      if (!hasFace && !hasFingerprint) {
        this.unlockAuthMethod = 'password';
      } else if (hasFace && !hasFingerprint) {
        this.unlockAuthMethod = 'face';
      } else if (hasFingerprint && !hasFace) {
        this.unlockAuthMethod = 'fingerprint';
      } else if (hasFace && hasFingerprint) {
        if (this.unlockAuthMethod === 'password') {
          this.unlockAuthMethod = 'fingerprint';
        }
      }
    } catch {
      this.unlockBiometricInfo = null;
    }
  }

  public async retryBiometricConnection(): Promise<void> {
    this.showUnlockNotify('Checking biometric device connection...', 'info');
    const ok = await this.dpService.checkConnection();
    if (ok) {
      this.showUnlockNotify('Biometric device connected and ready!', 'success');
    } else {
      this.showUnlockNotify('No biometric device detected. Please connect your scanner.', 'error');
    }
  }

  public async onUnlock(): Promise<void> {
    if (this.loading) return;

    if (!this.unlockUsername.trim()) {
      this.showUnlockNotify('No active user found to unlock.', 'error');
      return;
    }
    if (!this.unlockPassword) {
      this.showUnlockNotify('Please enter your password.', 'error');
      return;
    }

    // OPTION 1: Username & Password Unlock
    if (this.unlockAuthMethod === 'password') {
      this.unlockStandard();
      return;
    }

    // OPTION 2: Username, Password & Fingerprint Unlock
    if (this.unlockAuthMethod === 'fingerprint') {
      if (!this.dpService.isConnected) {
        this.showUnlockNotify('Fingerprint scanner not detected. Please connect your scanner or switch to another option.', 'error');
        await this.retryBiometricConnection();
        return;
      }
      this.isScanning = true;
      this.showUnlockNotify('Please place your finger on the scanner to unlock.', 'info');
      await this.dpService.startCapture();
      return;
    }

    // OPTION 3: Username, Password & Face Unlock
    if (this.unlockAuthMethod === 'face') {
      this.showUnlockNotify('Activating face recognition...', 'info');
      await this.startUnlockFaceScan();
      return;
    }
  }

  public async startUnlockFaceScan(): Promise<void> {
    this.faceVerified = false;
    this.isScanning = true;

    setTimeout(async () => {
      const elements = this.faceElementsProvider ? this.faceElementsProvider() : {};
      const videoEl = elements.videoEl;
      const captureCanvas = elements.captureCanvas;
      const displayCanvas = elements.displayCanvas;

      if (!videoEl || !captureCanvas) {
        console.warn('Unlock face video or canvas element not found in DOM');
        this.faceStatus = 'Camera elements not initialized';
        return;
      }

      await this.faceService.startCapture(videoEl, captureCanvas, displayCanvas);
    }, 100);
  }

  public captureUnlockFaceSnapshot(): void {
    const elements = this.faceElementsProvider ? this.faceElementsProvider() : {};
    if (!elements.videoEl || !elements.captureCanvas) return;
    this.faceService.captureSnapshot(elements.videoEl, elements.captureCanvas);
  }

  public useUnlockMockFace(): void {
    const syntheticFace = this.createSyntheticFace();
    this.onUnlockSampleCaptured(syntheticFace, 'face');
  }

  public async cancelScan(notify = true): Promise<void> {
    if (!this.isScanning) return;
    this.isScanning = false;
    this.faceVerified = false;
    if (this.unlockAuthMethod === 'fingerprint') {
      await this.dpService.stopCapture();
      if (notify) this.showUnlockNotify('Fingerprint scan cancelled.', 'info');
    } else {
      this.faceService.stopCapture();
      if (notify) this.showUnlockNotify('Face scan cancelled.', 'info');
    }
  }

  public async onUnlockScannerIconClick(): Promise<void> {
    if (this.unlockAuthMethod === 'fingerprint') {
      if (!this.dpService.isConnected) {
        await this.retryBiometricConnection();
        return;
      }
    }

    if (this.isScanning) {
      await this.cancelScan();
      return;
    }

    if (!this.unlockUsername.trim() || !this.unlockPassword) {
      this.showUnlockNotify('Please enter your password, then click Unlock.', 'info');
      return;
    }

    await this.onUnlock();
  }

  // =========================================================================
  // INTERNAL HELPERS
  // =========================================================================

  private getCurrentUsername(): string {
    const currentUser = this.authService.currentUserValue;
    return currentUser?.username || currentUser?.defaultUsername || currentUser?.name || '';
  }

  private prepareUnlockPromptState(showPrompt: boolean): void {
    this.unlockUsername = this.getCurrentUsername();
    this.unlockPassword = '';
    this.showUnlockPassword = false;
    this.unlockNotification = null;
    this.isScanning = false;
    this.faceVerified = false;
    this.loading = false;
    this.isUnlockPromptVisible = showPrompt;
  }

  private showUnlockNotify(message: string, type: 'info' | 'success' | 'error' | 'warning' = 'info'): void {
    this.unlockNotification = { message, type };
    this.toastService.show(message, type);
  }

  private unlockStandard(): void {
    this.loading = true;
    this.unlockNotification = null;

    this.authService.login({ username: this.unlockUsername.trim(), password: this.unlockPassword }).subscribe({
      next: () => {
        this.loading = false;
        this.onUnlockSuccess();
      },
      error: (err) => {
        this.loading = false;
        const errPayload = err.error;
        if (errPayload && errPayload.requiresBiometric) {
          if (errPayload.hasFace && !errPayload.hasFingerprint) {
            this.setUnlockAuthMethod('face');
          } else {
            this.setUnlockAuthMethod('fingerprint');
          }
          this.showUnlockNotify(
            errPayload.message || 'Biometric verification required for this account. Please select Fingerprint or Face Scan.',
            'error'
          );
          return;
        }

        const errMsg = err.error?.message || (typeof err.error === 'string' ? err.error : null) || err.message || 'Invalid username or password';
        this.showUnlockNotify(errMsg, 'error');
      }
    });
  }

  private onUnlockSampleCaptured(base64Image: string, type: 'fingerprint' | 'face'): void {
    this.isScanning = false;
    this.loading = true;
    this.lastCapturedLength = base64Image?.length || 0;
    if (type === 'face') {
      this.faceVerified = true;
    }

    const authObservable = type === 'face'
      ? this.authService.loginFace({
          username: this.unlockUsername.trim(),
          password: this.unlockPassword,
          face: base64Image
        })
      : this.authService.loginFinger({
          username: this.unlockUsername.trim(),
          password: this.unlockPassword,
          finger: base64Image
        });

    authObservable.subscribe({
      next: () => {
        this.loading = false;
        this.faceVerified = false;
        this.onUnlockSuccess();
      },
      error: (err) => {
        this.loading = false;
        this.faceVerified = false;
        const errMsg = err.error?.message || (typeof err.error === 'string' ? err.error : null) || err.message || 'Authentication failed. Please try again.';
        this.showUnlockNotify(errMsg, 'error');
      }
    });
  }

  private onUnlockSuccess(): void {
    this.unlock();
    this.toastService.show('Screen unlocked successfully!', 'success');
  }

  private applyExternalLockState(locked: boolean): void {
    if (locked) {
      if (!this.isDualScreenWindow()) {
        this.prepareUnlockPromptState(true);
        this.checkUnlockUserBiometrics();
      } else {
        this.isUnlockPromptVisible = false;
      }
    } else {
      this.isUnlockPromptVisible = false;
      this.isScanning = false;
      this.faceVerified = false;
      this.loading = false;
      this.unlockPassword = '';
      this.unlockNotification = null;
      this.dpService.stopCapture();
      this.faceService.stopCapture();
    }

    if (this.isLockedSubject.value !== locked) {
      this.isLockedSubject.next(locked);
    }
  }

  private setLockState(locked: boolean): void {
    try {
      if (locked) {
        localStorage.setItem(SCREEN_LOCK_STORAGE_KEY, 'true');
      } else {
        localStorage.removeItem(SCREEN_LOCK_STORAGE_KEY);
      }
    } catch (e) {
      console.warn('Unable to persist screen lock state to localStorage:', e);
    }

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({ locked });
      } catch (e) {
        console.warn('Unable to broadcast screen lock state:', e);
      }
    }

    if (this.isLockedSubject.value !== locked) {
      this.isLockedSubject.next(locked);
    }
  }

  private readInitialState(): boolean {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(SCREEN_LOCK_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  }

  private createSyntheticFace(): string {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 160;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#404040';
      ctx.fillRect(0, 0, 160, 160);
      ctx.fillStyle = '#d3d3d3';
      ctx.beginPath();
      ctx.ellipse(80, 80, 50, 60, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.ellipse(59, 66, 9, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(101, 66, 9, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(80, 75);
      ctx.lineTo(80, 100);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(80, 105, 20, 0, Math.PI);
      ctx.stroke();
    }
    return canvas.toDataURL('image/png');
  }

  ngOnDestroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', this.handleStorageEvent);
      window.removeEventListener('focus', this.handleWindowSync);
      document.removeEventListener('visibilitychange', this.handleWindowSync);
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
    if (this.dpConnectSub) this.dpConnectSub.unsubscribe();
    if (this.dpSampleSub) this.dpSampleSub.unsubscribe();
    if (this.faceSampleSub) this.faceSampleSub.unsubscribe();
    if (this.faceStatusSub) this.faceStatusSub.unsubscribe();
    this.cancelScan(false);
  }
}
