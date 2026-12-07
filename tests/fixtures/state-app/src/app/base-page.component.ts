export abstract class BasePage {
  loading = false;

  protected done() {
    this.loading = false;
  }

  refresh() {
    this.loading = true;
  }
}
