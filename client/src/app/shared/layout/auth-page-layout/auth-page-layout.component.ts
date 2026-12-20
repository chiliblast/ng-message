import { Component, inject } from '@angular/core';
import { GridShapeComponent } from '../../components/common/grid-shape/grid-shape.component';
import { RouterModule } from '@angular/router';
import { ThemeToggleTwoComponent } from '../../components/common/theme-toggle-two/theme-toggle-two.component';
import { CommonModule } from '@angular/common';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faServer, faNetworkWired } from '@fortawesome/free-solid-svg-icons';
import { SocketService } from '../../../services/socket.service';
import { NgMessageSocketService } from '../../../services/ng-message-socket.service';

@Component({
  selector: 'app-auth-page-layout',
  imports: [
    GridShapeComponent,
    RouterModule,
    ThemeToggleTwoComponent,
    CommonModule,
    FontAwesomeModule
  ],
  templateUrl: './auth-page-layout.component.html',
  styles: ``
})
export class AuthPageLayoutComponent {
  private socketService = inject(SocketService);
  public ngMessageSocketService = inject(NgMessageSocketService);
  readonly connected$ = this.socketService.connected$;
  readonly ngMessageSocketConnected$ = this.ngMessageSocketService.isConnected$;
  faServer = faServer;
  faNetworkWired = faNetworkWired;
}
