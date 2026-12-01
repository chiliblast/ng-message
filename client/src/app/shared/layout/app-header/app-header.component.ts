import { Component, ElementRef, ViewChild, inject } from '@angular/core';
import { SidebarService } from '../../services/sidebar.service';
import { CommonModule } from '@angular/common';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faServer } from '@fortawesome/free-solid-svg-icons';
import { RouterModule } from '@angular/router';
import { ThemeToggleButtonComponent } from '../../components/common/theme-toggle/theme-toggle-button.component';
import { NotificationDropdownComponent } from '../../components/header/notification-dropdown/notification-dropdown.component';
import { UserDropdownComponent } from '../../components/header/user-dropdown/user-dropdown.component';
import { SocketService } from '../../../services/socket.service';
import { NotificationService } from '../../../services/notification.service';
import { SearchService } from '../../../services/search.service';
import { AuthService } from '../../../services/auth.service';
import { HierarchyService } from '../../../services/hierarchy.service';
import { FormsModule } from '@angular/forms';
import { Tree, TreeItem, TreeItemGroup } from '@angular/aria/tree';
import { MessageModalComponent } from '../../../pages/home/modals/message-modal/message-modal.component';
import { DigitalPersonaService } from '../../../services/digital-persona.service';
import { DigitalPersonaFaceService } from '../../../services/digital-persona-face.service';
import { ToastService } from '../../../services/toast.service';
import { ScreenLockService } from '../../../services/screen-lock.service';
import { Subscription, firstValueFrom } from 'rxjs';
import { environment } from '../../../../environments/environment';

declare var HTMLMagnifier: any;

@Component({
  selector: 'app-header',
  imports: [
    CommonModule,
    RouterModule,
    ThemeToggleButtonComponent,
    NotificationDropdownComponent,
    UserDropdownComponent,
    FontAwesomeModule,
    FormsModule,
    Tree, TreeItem, TreeItemGroup,
    MessageModalComponent
  ],
  templateUrl: './app-header.component.html',
})
export class AppHeaderComponent {
  @ViewChild('unlockFaceVideo') unlockFaceVideoRef?: ElementRef<HTMLVideoElement>;
  @ViewChild('unlockCaptureCanvas') unlockCaptureCanvasRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('unlockDisplayCanvas') unlockDisplayCanvasRef?: ElementRef<HTMLCanvasElement>;

  isApplicationMenuOpen = false;
  readonly isMobileOpen$;
  readonly connected$;
  faServer = faServer;
  
  magnifier: any;
  isMagnifierEnabled = false;
  
  // Download URL for HID Authentication Device Client Setup from server-java-ant
  public adcDownloadUrl = `${environment.biometricApiUrl}/downloads/HID%20Authentication%20Device%20Client.exe`;

  // Screen Lock & 3-Option Unlock State
  isLocked = false;
  isUnlockPromptVisible = false;
  unlockUsername = '';
  unlockPassword = '';
  showUnlockPassword = false;
  unlockAuthMethod: 'password' | 'fingerprint' | 'face' = 'password';
  unlockBiometricInfo: { hasFace: boolean; hasFingerprint: boolean; requiresBiometric: boolean; fingerprintEnrolledAt?: string | null; faceEnrolledAt?: string | null } | null = null;
  unlockNotification: { message: string; type: 'info' | 'success' | 'error' | 'warning' } | null = null;
  loading = false;
  isScanning = false;
  faceStatus = 'Ready';
  isMirrored = true;
  faceVerified = false;
  lastCapturedLength = 0;

  private unlockUsernameDebounceTimer: any = null;
  private lockSub?: Subscription;
  private dpConnectSub?: Subscription;
  private dpSampleSub?: Subscription;
  private faceSampleSub?: Subscription;
  private faceStatusSub?: Subscription;

  private showUnlockNotify(message: string, type: 'info' | 'success' | 'error' | 'warning' = 'info') {
    this.unlockNotification = { message, type };
    this.toastService.show(message, type);
  }

  lockScreen() {
    const currentUser = this.authService.currentUserValue;
    this.unlockUsername = currentUser?.username || currentUser?.defaultUsername || currentUser?.name || '';
    this.unlockPassword = '';
    this.showUnlockPassword = false;
    this.unlockNotification = null;
    this.isScanning = false;
    this.faceVerified = false;
    this.loading = false;
    this.isLocked = true;
    this.isUnlockPromptVisible = true;
    this.screenLockService.lock();
    this.dpService.checkConnection();
    this.checkUnlockUserBiometrics();
  }

  showUnlockPrompt() {
    this.isUnlockPromptVisible = true;
    if (!this.unlockUsername) {
      const currentUser = this.authService.currentUserValue;
      this.unlockUsername = currentUser?.username || currentUser?.defaultUsername || currentUser?.name || '';
    }
    this.dpService.checkConnection();
    this.checkUnlockUserBiometrics();
  }

  cancelUnlock() {
    this.isUnlockPromptVisible = false;
    this.unlockNotification = null;
    this.cancelScan(false);
  }

  toggleUnlockPasswordVisibility() {
    this.showUnlockPassword = !this.showUnlockPassword;
  }

  toggleMirror() {
    this.isMirrored = !this.isMirrored;
    this.faceService.setMirror(this.isMirrored);
  }

  setUnlockAuthMethod(method: 'password' | 'fingerprint' | 'face') {
    if (this.unlockAuthMethod === method) return;
    if (this.isScanning) {
      this.cancelScan(false);
    }
    this.unlockAuthMethod = method;
    this.unlockNotification = null;
  }

  onUnlockUsernameChange() {
    if (this.unlockUsernameDebounceTimer) {
      clearTimeout(this.unlockUsernameDebounceTimer);
    }
    const trimmed = this.unlockUsername?.trim();
    if (!trimmed) {
      this.unlockBiometricInfo = null;
      return;
    }
    this.unlockUsernameDebounceTimer = setTimeout(() => {
      this.checkUnlockUserBiometrics();
    }, 350);
  }

  async checkUnlockUserBiometrics() {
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

  async retryBiometricConnection() {
    this.showUnlockNotify('Checking biometric device connection...', 'info');
    const ok = await this.dpService.checkConnection();
    if (ok) {
      this.showUnlockNotify('Biometric device connected and ready!', 'success');
    } else {
      this.showUnlockNotify('No biometric device detected. Please connect your scanner.', 'error');
    }
  }

  async onUnlock() {
    if (this.loading) return;

    if (!this.unlockUsername.trim()) {
      this.showUnlockNotify('Please enter your username.', 'error');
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

  async startUnlockFaceScan() {
    this.faceVerified = false;
    this.isScanning = true;

    setTimeout(async () => {
      const videoEl = this.unlockFaceVideoRef?.nativeElement;
      const captureCanvas = this.unlockCaptureCanvasRef?.nativeElement;
      const displayCanvas = this.unlockDisplayCanvasRef?.nativeElement;

      if (!videoEl || !captureCanvas) {
        console.warn('Unlock face video or canvas element not found in DOM');
        this.faceStatus = 'Camera elements not initialized';
        return;
      }

      await this.faceService.startCapture(videoEl, captureCanvas, displayCanvas);
    }, 100);
  }

  captureUnlockFaceSnapshot() {
    const videoEl = this.unlockFaceVideoRef?.nativeElement;
    const captureCanvas = this.unlockCaptureCanvasRef?.nativeElement;
    if (!videoEl || !captureCanvas) return;
    this.faceService.captureSnapshot(videoEl, captureCanvas);
  }

  useUnlockMockFace() {
    const syntheticFace = this.createSyntheticFace();
    this.onUnlockSampleCaptured(syntheticFace, 'face');
  }

  async cancelScan(notify = true) {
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

  async onUnlockScannerIconClick() {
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
      this.showUnlockNotify('Please enter your username and password, then click Unlock.', 'info');
      return;
    }

    await this.onUnlock();
  }

  private unlockStandard() {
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

  private onUnlockSampleCaptured(base64Image: string, type: 'fingerprint' | 'face') {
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

  private onUnlockSuccess() {
    this.isLocked = false;
    this.isUnlockPromptVisible = false;
    this.isScanning = false;
    this.faceVerified = false;
    this.unlockPassword = '';
    this.unlockNotification = null;
    this.dpService.stopCapture();
    this.faceService.stopCapture();
    this.screenLockService.unlock();
    this.toastService.show('Screen unlocked successfully!', 'success');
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

  async openDualScreen() {
    const route = '/home-standalone'; // Open the standalone home page without layout
    const windowName = 'DualScreenHome_' + Date.now();

    try {
      // Check if the modern Window Management API is supported
      if ('getScreenDetails' in window) {
        const screenDetails = await (window as any).getScreenDetails();
        // Find the first screen that is not the current one
        const secondScreen = screenDetails.screens.find((s: any) => s !== screenDetails.currentScreen);
        
        if (secondScreen) {
          // Open exactly on the bounds of the second screen
          window.open(route, windowName, `left=${secondScreen.availLeft},top=${secondScreen.availTop},width=${secondScreen.availWidth},height=${secondScreen.availHeight}`);
          return;
        }
      }
      
      // Fallback: just open a new window
      window.open(route, windowName, 'width=1280,height=800,left=800,top=0');
    } catch (e) {
      console.error('Dual screen error:', e);
      // Fallback if permission denied
      window.open(route, windowName, 'width=1280,height=800');
    }
  }

  dropdownNodes: any[] = [];
  selectedNodes: any[] = [];
  isDropdownOpen = false;
  showMessageModal = false;

  user$;
  @ViewChild('searchInput') searchInput!: ElementRef<HTMLInputElement>;

  constructor(
    public sidebarService: SidebarService,
    private socketService: SocketService,
    private notificationService: NotificationService,
    private searchService: SearchService,
    private authService: AuthService,
    private hierarchyService: HierarchyService,
    public dpService: DigitalPersonaService,
    public faceService: DigitalPersonaFaceService,
    private toastService: ToastService,
    private screenLockService: ScreenLockService
  ) {
    this.user$ = this.authService.user$;
    this.isMobileOpen$ = this.sidebarService.isMobileOpen$;
    this.connected$ = this.socketService.connected$;

    this.lockSub = this.screenLockService.isLocked$.subscribe(locked => {
      this.isLocked = locked;
      if (locked) {
        if (!this.unlockUsername) {
          const currentUser = this.authService.currentUserValue;
          this.unlockUsername = currentUser?.username || currentUser?.defaultUsername || currentUser?.name || '';
        }
        this.checkUnlockUserBiometrics();
      } else {
        this.isUnlockPromptVisible = false;
        this.isScanning = false;
        this.faceVerified = false;
        this.unlockPassword = '';
        this.unlockNotification = null;
      }
    });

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

    this.hierarchyService.getHierarchy().subscribe(tree => {
      this.dropdownNodes = tree;
    });

    this.hierarchyService.selectedNodes$.subscribe(nodes => {
      this.selectedNodes = nodes;
    });

    // Request Push Notification Permission
    this.notificationService.subscribeToNotifications();
    this.notificationService.listenForNotifications();
    
    try {
      this.magnifier = new HTMLMagnifier({ zoom: 2, shape: 'square', width: 400, height: 300 });
    } catch (e) {
      console.error('Failed to initialize HTMLMagnifier:', e);
    }
  }

  toggleMagnifier(event: MouseEvent) {
    this.isMagnifierEnabled = !this.isMagnifierEnabled;
    if (this.isMagnifierEnabled) {
      this.magnifier.show(event);
    } else {
      this.magnifier.hide();
    }
  }

  toggleNodeSelection(node: any) {
    const currentSelected = [...this.hierarchyService.getSelectedNodes()];
    const index = currentSelected.findIndex(n => n.groupId === node.groupId);
    if (index > -1) {
      currentSelected.splice(index, 1);
    } else {
      currentSelected.push(node);
    }
    this.hierarchyService.setSelectedNodes(currentSelected);
  }

  isSelected(node: any): boolean {
    return this.selectedNodes.some(n => n.groupId === node.groupId);
  }

  openMessageModal() {
    this.showMessageModal = true;
  }

  getNodeColor(depth: any): string {
    const numericDepth = Number(depth);
    switch (numericDepth) {
      case 0: return 'brand';
      case 1: return 'blue';
      case 2: return 'success';
      case 3: return 'warning';
      case 4: return 'purple';
      case 5: return 'indigo';
      default: return 'brand';
    }
  }

  getCheckboxColorClass(node: any): string {
    const color = this.getNodeColor(node.depthFromStart);
    switch (color) {
      case 'brand': return 'border-brand-500 text-brand-500 focus:ring-brand-500';
      case 'blue': return 'border-blue-500 text-blue-500 focus:ring-blue-500';
      case 'success': return 'border-success-500 text-success-500 focus:ring-success-500';
      case 'warning': return 'border-warning-500 text-warning-500 focus:ring-warning-500';
      case 'purple': return 'border-purple-500 text-purple-500 focus:ring-purple-500';
      case 'indigo': return 'border-indigo-500 text-indigo-500 focus:ring-indigo-500';
      default: return 'border-gray-300 text-brand-500 focus:ring-brand-500';
    }
  }

  onSearch(event: any) {
    const query = event.target.value;
    this.searchService.setSearchQuery(query);
  }

  handleToggle() {
    if (window.innerWidth >= 1280) {
      this.sidebarService.toggleExpanded();
    } else {
      this.sidebarService.toggleMobileOpen();
    }
  }

  toggleApplicationMenu() {
    this.isApplicationMenuOpen = !this.isApplicationMenuOpen;
  }

  ngAfterViewInit() {
    document.addEventListener('keydown', this.handleKeyDown);
  }

  ngOnDestroy() {
    document.removeEventListener('keydown', this.handleKeyDown);
    if (this.unlockUsernameDebounceTimer) clearTimeout(this.unlockUsernameDebounceTimer);
    if (this.lockSub) this.lockSub.unsubscribe();
    if (this.dpConnectSub) this.dpConnectSub.unsubscribe();
    if (this.dpSampleSub) this.dpSampleSub.unsubscribe();
    if (this.faceSampleSub) this.faceSampleSub.unsubscribe();
    if (this.faceStatusSub) this.faceStatusSub.unsubscribe();
    this.cancelScan(false);
  }

  handleKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
      event.preventDefault();
      this.searchInput?.nativeElement.focus();
    }
  };
}
