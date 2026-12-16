import { Component, ElementRef, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ScreenLockService } from '../../../../services/screen-lock.service';

@Component({
  selector: 'app-screen-lock-overlay',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './screen-lock-overlay.component.html'
})
export class ScreenLockOverlayComponent implements OnInit, OnDestroy {
  public screenLockService = inject(ScreenLockService);

  @ViewChild('unlockFaceVideo') unlockFaceVideoRef?: ElementRef<HTMLVideoElement>;
  @ViewChild('unlockCaptureCanvas') unlockCaptureCanvasRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('unlockDisplayCanvas') unlockDisplayCanvasRef?: ElementRef<HTMLCanvasElement>;

  ngOnInit(): void {
    this.screenLockService.registerFaceElementsProvider(() => ({
      videoEl: this.unlockFaceVideoRef?.nativeElement,
      captureCanvas: this.unlockCaptureCanvasRef?.nativeElement,
      displayCanvas: this.unlockDisplayCanvasRef?.nativeElement
    }));
  }

  ngOnDestroy(): void {
    this.screenLockService.registerFaceElementsProvider(null);
  }
}

