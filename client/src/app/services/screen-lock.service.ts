import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

const SCREEN_LOCK_STORAGE_KEY = 'ng_message_screen_locked';
const SCREEN_LOCK_CHANNEL = 'ng-message-screen-lock';

@Injectable({
  providedIn: 'root'
})
export class ScreenLockService implements OnDestroy {
  private isLockedSubject = new BehaviorSubject<boolean>(this.readInitialState());
  public readonly isLocked$ = this.isLockedSubject.asObservable();

  private broadcastChannel: BroadcastChannel | null = null;

  private readonly handleStorageEvent = (event: StorageEvent) => {
    if (event.key === SCREEN_LOCK_STORAGE_KEY) {
      const locked = event.newValue === 'true';
      this.ngZone.run(() => {
        if (this.isLockedSubject.value !== locked) {
          this.isLockedSubject.next(locked);
        }
      });
    }
  };

  constructor(private ngZone: NgZone) {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.handleStorageEvent);

      if ('BroadcastChannel' in window) {
        try {
          this.broadcastChannel = new BroadcastChannel(SCREEN_LOCK_CHANNEL);
          this.broadcastChannel.onmessage = (event: MessageEvent) => {
            if (event.data && typeof event.data.locked === 'boolean') {
              const locked = event.data.locked;
              this.ngZone.run(() => {
                if (this.isLockedSubject.value !== locked) {
                  this.isLockedSubject.next(locked);
                }
              });
            }
          };
        } catch (e) {
          console.warn('BroadcastChannel not available for screen lock sync:', e);
        }
      }
    }
  }

  get isLocked(): boolean {
    return this.isLockedSubject.value;
  }

  public isDualScreenWindow(): boolean {
    if (typeof window === 'undefined') return false;
    return (
      window.name.startsWith('DualScreenHome') ||
      window.location.pathname.includes('home-standalone')
    );
  }

  public lock(): void {
    this.setLockState(true);
  }

  public unlock(): void {
    this.setLockState(false);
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

  ngOnDestroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', this.handleStorageEvent);
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
  }
}

