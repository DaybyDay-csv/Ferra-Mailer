import Stripe from 'stripe';
import { configuracion, json, procesarEvento, respuestaError, stripePara } from '../../checkout/servicio.js';

export async function onRequestPost({ request, env }) {
  const config = configuracion(env);
  if (!config) return json({ error: 'Webhook pendiente de configuración.' }, 503);
  const firma = request.headers.get('Stripe-Signature');
  if (!firma) return json({ error: 'Firma requerida.' }, 400);
  const stripe = stripePara(env);
  let evento;
  try {
    evento = await stripe.webhooks.constructEventAsync(await request.text(), firma, env.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider());
  } catch { return json({ error: 'Firma inválida.' }, 400); }
  try {
    await procesarEvento(config, env, stripe, evento);
    return json({ recibido: true });
  } catch (error) { return respuestaError(error); }
}
