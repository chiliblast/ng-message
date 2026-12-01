import { Component, HostListener, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ToastComponent } from './shared/components/ui/toast/toast.component';
import { ScreenLockService } from './services/screen-lock.service';
import { AuthService } from './services/auth.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    ToastComponent
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  title = 'Angular Ecommerce Dashboard | TailAdmin';

  public screenLockService = inject(ScreenLockService);
  private authService = inject(AuthService);

  get isDualScreenLocked(): boolean {
    return (
      this.screenLockService.isLocked &&
      this.screenLockService.isDualScreenWindow() &&
      !!this.authService.currentUserValue
    );
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent) {
    if (this.isDualScreenLocked) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
}
