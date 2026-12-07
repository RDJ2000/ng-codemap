// No @angular/forms import: the helper only receives a form.
export function resetAll(form: { reset(): void; markAllAsTouched(): void }) {
  form.reset();
  form.markAllAsTouched();
}
