import { Directive, HostBinding, HostListener, Input } from '@angular/core';

@Directive({ selector: '[appHighlight]' })
export class HighlightDirective {
  @Input() appHighlight = '';
  hovered = false;

  @HostBinding('class.hovered')
  get isHovered(): boolean {
    return this.hovered;
  }

  @HostListener('mouseenter')
  onEnter() {
    this.hovered = true;
  }

  @HostListener('mouseleave')
  onLeave() {
    this.hovered = false;
  }
}
