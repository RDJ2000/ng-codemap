import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { AppComponent } from './app.component';
import { ProductListComponent } from './products/product-list.component';
import { ProductCardComponent } from './products/product-card.component';
import { ShortenPipe } from './shared/shorten.pipe';
import { HighlightDirective } from './shared/highlight.directive';
import { AuthInterceptor } from './core/auth.interceptor';
import { routes } from './app-routing';

@NgModule({
  declarations: [AppComponent, ProductListComponent, ProductCardComponent, ShortenPipe, HighlightDirective],
  imports: [BrowserModule, FormsModule, ReactiveFormsModule, RouterModule.forRoot(routes)],
  providers: [{ provide: HTTP_INTERCEPTORS, useClass: AuthInterceptor, multi: true }],
  bootstrap: [AppComponent],
})
export class AppModule {}
