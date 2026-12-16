/**
 * Receptor de posiciones de la app gratuita Traccar Client (Android / iPhone).
 * Dirección que se pone en la app:  https://logistica.grupodtodo.com/.netlify/functions/traccar
 * La lógica está en api.mjs (recibirPosicion).
 */
import { recibirPosicion } from './api.mjs';

export default async function traccar(req, context) {
  return recibirPosicion(req, context);
}
