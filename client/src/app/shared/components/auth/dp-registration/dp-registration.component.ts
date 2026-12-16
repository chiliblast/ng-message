import { Component, inject, Output, EventEmitter, Input, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ModalComponent } from '../../ui/modal/modal.component';
import { ButtonComponent } from '../../ui/button/button.component';
import { AuthService } from '../../../../services/auth.service';
import { ToastService } from '../../../../services/toast.service';
import { DigitalPersonaService } from '../../../../services/digital-persona.service';
import { Subscription } from 'rxjs';
import { environment } from '../../../../../environments/environment';

@Component({
  selector: 'app-dp-registration',
  standalone: true,
  imports: [CommonModule, FormsModule, ModalComponent, ButtonComponent],
  templateUrl: './dp-registration.component.html',
  styles: ``
})
export class DpRegistrationComponent implements OnInit, OnDestroy {
  @Input() isOpen = false;
  @Output() close = new EventEmitter<void>();

  private authService = inject(AuthService);
  private toastService = inject(ToastService);
  public dpService = inject(DigitalPersonaService);

  loading = false;
  isScanning = false;
  password = '';
  showPassword = false;
  registrationError = '';

  // Two-scan same-finger verification state
  scanStep: 0 | 1 | 2 = 0;
  firstScanBase64: string | null = null;
  private secondScanTimer: any = null;

  // Direct download link from server-java-ant offline repository
  public adcDownloadUrl = `${environment.biometricApiUrl}/downloads/HID%20Authentication%20Device%20Client.exe`;

  isConnected$ = this.dpService.isConnected$;
  status$ = this.dpService.status$;
  private captureSub!: Subscription;
  private connectSub?: Subscription;

  get currentUsername(): string {
    const user = this.authService.currentUserValue;
    return user ? (user.username || user.defaultUsername || user.name || '') : '';
  }

  ngOnInit() {
    this.dpService.checkConnection();

    this.connectSub = this.dpService.isConnected$.subscribe(connected => {
      if (!connected && this.isScanning) {
        this.resetScanState();
        this.dpService.stopCapture();
        this.toastService.show('Biometric scanner disconnected.', 'error');
      }
    });

    this.captureSub = this.dpService.sample$.subscribe(base64Image => {
      if (!this.isScanning || this.loading || !base64Image) {
        return;
      }

      if (this.scanStep === 1) {
        // First scan captured — prompt user for second scan of the SAME finger
        this.firstScanBase64 = base64Image;
        this.scanStep = 2;
        this.registrationError = '';
        this.toastService.show('Scan 1 of 2 captured! Place the SAME finger again to confirm.', 'info');

        // Briefly stop & restart acquisition so the reader cleanly captures the second press
        this.dpService.stopCapture().then(() => {
          this.secondScanTimer = setTimeout(() => {
            if (this.isScanning && this.scanStep === 2 && this.dpService.isConnected) {
              this.dpService.startCapture();
            }
          }, 450);
        });
      } else if (this.scanStep === 2 && this.firstScanBase64) {
        // Second scan captured — submit both scans to server-java-ant for match verification
        const firstScan = this.firstScanBase64;
        this.isScanning = false;
        this.dpService.stopCapture();
        this.registerFingerprint(firstScan, base64Image);
      }
    });
  }

  ngOnDestroy() {
    if (this.secondScanTimer) clearTimeout(this.secondScanTimer);
    if (this.captureSub) this.captureSub.unsubscribe();
    if (this.connectSub) this.connectSub.unsubscribe();
    this.dpService.stopCapture();
  }

  private resetScanState() {
    if (this.secondScanTimer) {
      clearTimeout(this.secondScanTimer);
      this.secondScanTimer = null;
    }
    this.isScanning = false;
    this.scanStep = 0;
    this.firstScanBase64 = null;
  }

  onClose() {
    this.dpService.stopCapture();
    this.resetScanState();
    this.password = '';
    this.showPassword = false;
    this.registrationError = '';
    this.loading = false;
    this.close.emit();
  }

  togglePasswordVisibility() {
    this.showPassword = !this.showPassword;
  }

  async retryBiometricConnection() {
    this.dpService.createReader();
    const connected = await this.dpService.checkConnection();
    if (connected) {
      this.toastService.show('DigitalPersona scanner connected!', 'success');
    } else {
      this.toastService.show('Scanner not detected. Please verify USB connection or ADC service.', 'error');
    }
  }

  async startScan() {
    if (!this.password.trim()) {
      this.toastService.show('Please enter your password to confirm identity.', 'error');
      return;
    }
    if (!this.dpService.isConnected) {
      this.toastService.show('Fingerprint scanner not detected. Please plug in your device.', 'error');
      return;
    }
    this.registrationError = '';
    this.firstScanBase64 = null;
    this.scanStep = 1;
    this.isScanning = true;
    await this.dpService.startCapture();
  }

  cancelScan() {
    this.dpService.stopCapture();
    this.resetScanState();
  }

  private registerFingerprint(firstBase64Image: string, secondBase64Image: string) {
    if (!firstBase64Image || !secondBase64Image) return;

    const username = this.currentUsername;
    if (!username) {
      this.toastService.show('You must be logged in to register biometrics.', 'error');
      this.resetScanState();
      return;
    }

    if (!this.password.trim()) {
      this.toastService.show('Please enter your password to confirm registration.', 'error');
      this.resetScanState();
      return;
    }

    this.loading = true;
    this.registrationError = '';

    const payload = {
      username: username,
      password: this.password.trim(),
      finger: firstBase64Image,
      finger2: secondBase64Image
    };

    console.log('🖐️ [server-java-ant Fingerprint Registration] Submitting 2 fingerprint scans for verification:', payload.username);

    this.authService.registerFinger(payload).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.resetScanState();
        this.toastService.show(res?.message || 'Fingerprint template verified and registered successfully!', 'success');
        setTimeout(() => {
          this.onClose();
        }, 1200);
      },
      error: (err: any) => {
        this.loading = false;
        this.resetScanState();
        const msg = err.error?.message || err.message || 'Fingerprint scans did not match. Please provide finger scans again.';
        this.registrationError = msg;
        this.toastService.show(msg, 'error');
      }
    });
  }
}
