import { Component, HostListener, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ToastComponent } from './shared/components/ui/toast/toast.component';
import { ScreenLockOverlayComponent } from './shared/components/auth/screen-lock-overlay/screen-lock-overlay.component';
import { ScreenLockService } from './services/screen-lock.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    ToastComponent,
    ScreenLockOverlayComponent
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  title = 'Angular Ecommerce Dashboard | TailAdmin';

  public screenLockService = inject(ScreenLockService);

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent) {
    if (this.screenLockService.shouldShowLockOverlay && this.screenLockService.isDualScreenWindow()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
}
