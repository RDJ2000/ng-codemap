import type { Detector } from '../../core/types.js';
import { angularMetaDetector } from './angular-meta.js';
import { callsDetector } from './calls.js';
import { diDetector } from './di.js';
import { fieldsDetector } from './fields.js';
import { formsDetector } from './forms.js';
import { formTraceDetector } from './form-trace.js';
import { stateTraceDetector } from './state-trace.js';
import { functionsDetector } from './functions.js';
import { ngrxDetector } from './ngrx.js';
import { providersDetector } from './providers.js';
import { routesDetector } from './routes.js';
import { rxjsDetector } from './rxjs.js';
import { stateDetector } from './state.js';
import { symbolsDetector } from './symbols.js';
import { templateDetector } from './template.js';

/** Order matters: later detectors read what earlier ones recorded (state needs form/NgRx labels). */
export const defaultDetectors: Detector[] = [
  symbolsDetector,
  angularMetaDetector,
  providersDetector,
  routesDetector,
  diDetector,
  formsDetector,
  ngrxDetector,
  stateDetector,
  callsDetector,
  functionsDetector,
  fieldsDetector,
  rxjsDetector,
  templateDetector,
  formTraceDetector,
  stateTraceDetector,
];
