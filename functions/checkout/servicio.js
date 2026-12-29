import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import Stripe from 'stripe';

const sku = /^(SAND|HARD)-(DORADO|PLATEADO)-([SML])$/;
const intento = /^fr-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sesionId = /^cs_(test|live)_[A-Za-z0-9_]{1,120}$/;

export class CheckoutError extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

export function json(valor, status = 200) {
  return Response.json(valor, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export function respuestaError(error) {
  if (error instanceof CheckoutError) return json({ error: error.message }, error.status);
  console.error('Ferra Checkout', error?.type ?? error?.name ?? 'Unknown', error?.code ?? 'sin código', error instanceof ReferenceError ? error.message : error?.param ?? '');
  return json({ error: 'El checkout está temporalmente indisponible. Vuelve a intentarlo con la misma selección.' }, 503);
}

function entero(valor) {
  return /^\d{1,7}$/.test(valor ?? '') ? Number(valor) : null;
}

export function configuracion(env) {
  const modo = env.FERRA_CHECKOUT_MODE;
  if (!['test', 'live'].includes(modo)) return null;
  const origen = env.FERRA_CHECKOUT_ORIGIN;
  const inventario = env.FERRA_INVENTARIO_URL;
  const prefijo = modo === 'live' ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/;
  const envio = entero(env.FERRA_CHECKOUT_SHIPPING_CENTS);
  const precio = entero(env.FERRA_CHECKOUT_PRICE_CENTS ?? '4500');
  if (!prefijo.test(env.STRIPE_SECRET_KEY ?? '') || !env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_ACCOUNT_ID || !env.FERRA_INVENTARIO_TOKEN || !inventario || !origen || !precio || envio === null) return null;
  if (modo === 'live' && (origen !== 'https://ferra.es' || !inventario.startsWith('https://cal.ferra.es/') || !env.CF_ACCESS_CLIENT_ID || !env.CF_ACCESS_CLIENT_SECRET || env.FERRA_CHECKOUT_TAX !== 'automatic')) return null;
  if (modo === 'test' && !env.FERRA_CHECKOUT_ACCESS_CODE) return null;
  if (!env.FERRA_CHECKOUT_ACCESS_CODE && env.FERRA_CHECKOUT_OPEN !== 'public') return null;
  return { modo, origen, inventario: inventario.replace(/\/$/, ''), precio, envio, pais: 'ES', fiscalidad: modo === 'live' ? 'stripe_tax' : 'pruebas' };
}

export function stripePara(env) {
  return new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 1, timeout: 8000 });
}

export async function verificarCuenta(stripe, env) {
  const cuenta = await stripe.accounts.retrieveCurrent();
  if (cuenta.id !== env.STRIPE_ACCOUNT_ID) throw new CheckoutError(503, 'La cuenta de Stripe necesita revisión.');
  if (env.FERRA_CHECKOUT_MODE === 'live' && !cuenta.charges_enabled) throw new CheckoutError(503, 'La tienda aún está preparando los pagos.');
}

export async function inventario(config, env, ruta, method = 'GET', cuerpo) {
  const headers = { Authorization: `Bearer ${env.FERRA_INVENTARIO_TOKEN}` };
  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID;
    headers['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET;
  }
  if (cuerpo) headers['Content-Type'] = 'application/json';
  const respuesta = await fetch(`${config.inventario}${ruta}`, {
    method, headers, body: cuerpo ? JSON.stringify(cuerpo) : undefined, redirect: 'manual', signal: AbortSignal.timeout(7000),
  });
  if (respuesta.status === 404) throw new CheckoutError(404, 'El pedido no se encuentra en el inventario.');
  if (respuesta.status === 409) throw new CheckoutError(409, 'El stock o el estado del pedido ha cambiado.');
  if (!respuesta.ok) throw new CheckoutError(503, 'No hay conexión con el inventario.');
  return respuesta.json();
}

export function producto(codigo) {
  const coincidencia = sku.exec(codigo);
  if (!coincidencia) return null;
  const [, modelo, acabado, talla] = coincidencia;
  return `${modelo === 'SAND' ? 'Sand' : 'Hard'} · ${acabado === 'DORADO' ? 'Dorado' : 'Plateado'} · ${talla}`;
}

export function validarSolicitud(cuerpo, config, env) {
  const codigo = env.FERRA_CHECKOUT_ACCESS_CODE;
  if (codigo) {
    const recibido = typeof cuerpo?.acceso === 'string' ? Buffer.from(cuerpo.acceso) : Buffer.alloc(0);
    const esperado = Buffer.from(codigo);
    if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) throw new CheckoutError(403, 'Revisa tu código de acceso.');
  }
  if (!intento.test(cuerpo?.intento ?? '') || !producto(cuerpo?.sku ?? '') || !Number.isInteger(cuerpo.cantidad) || cuerpo.cantidad < 1 || cuerpo.cantidad > 5) {
    throw new CheckoutError(422, 'Elige modelo, acabado, talla y una cantidad de 1 a 5.');
  }
  return {
    referencia: cuerpo.intento,
    reserva: { lineas: { [cuerpo.sku]: cuerpo.cantidad }, checkout: { precio: config.precio, envio: config.envio, pais: config.pais, fiscalidad: config.fiscalidad } },
  };
}

function rutaPedido(referencia) {
  return `/pedidos/${referencia}`;
}

export async function iniciarCheckout(config, env, solicitud, stripe = stripePara(env)) {
  const { referencia, reserva } = validarSolicitud(solicitud, config, env);
  await verificarCuenta(stripe, env);
  const ruta = rutaPedido(referencia);
  const pedido = await inventario(config, env, ruta, 'PUT', reserva);
  if (pedido.estado !== 'reservado') throw new CheckoutError(409, 'Este intento ya tiene un pago registrado.');
  if (pedido.sesion_checkout) {
    const existente = await stripe.checkout.sessions.retrieve(pedido.sesion_checkout);
    if (existente.status === 'open' && existente.url) return existente.url;
    throw new CheckoutError(409, 'Este intento ya terminó. Actualiza la página para volver a intentar.');
  }
  const datos = pedido.checkout;
  const metadatos = { ferra_order: referencia, ferra_checkout: 'inventario_001' };
  const line_items = Object.entries(pedido.lineas).map(([codigo, quantity]) => ({
    quantity,
    price_data: {
      currency: 'eur', unit_amount: datos.precio, tax_behavior: 'inclusive',
      product_data: { name: `FERRA · ${producto(codigo)}`, metadata: { sku: codigo } },
    },
    ...(config.modo === 'test' && env.FERRA_TEST_TAX_RATE_ID ? { tax_rates: [env.FERRA_TEST_TAX_RATE_ID] } : {}),
  }));
  let sesion;
  try {
    sesion = await stripe.checkout.sessions.create({
      mode: 'payment', integration_identifier: 'ferra001-qnprzvka', line_items,
      client_reference_id: referencia, metadata: metadatos, payment_intent_data: { metadata: metadatos },
      automatic_tax: { enabled: datos.fiscalidad === 'stripe_tax' }, shipping_address_collection: { allowed_countries: [datos.pais] },
      shipping_options: [{ shipping_rate_data: {
        type: 'fixed_amount', display_name: config.modo === 'test' ? 'Envío de prueba' : 'Envío a domicilio',
        fixed_amount: { currency: 'eur', amount: datos.envio }, tax_behavior: 'inclusive',
      } }],
      expires_at: pedido.caduca,
      success_url: `${config.origen}/checkout/?sesion={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.origen}/checkout/?cancelado=1`,
      locale: 'es',
    }, { idempotencyKey: referencia });
  } catch (error) {
    // Un error de red, de idempotencia o en la ventana de expiración puede ocultar una sesión ya creada.
    if (error?.type === 'StripeInvalidRequestError' && error.raw?.type === 'invalid_request_error'
        && error.param && error.param !== 'expires_at' && error.statusCode === 400) {
      await inventario(config, env, `${ruta}/cancelacion`, 'PUT', { motivo: 'checkout_no_creado' });
    }
    throw error;
  }
  await inventario(config, env, `${ruta}/sesion`, 'PUT', { sesion: sesion.id });
  if (sesion.status !== 'open' || !sesion.url) throw new CheckoutError(409, 'Este intento ya no está abierto.');
  return sesion.url;
}

export async function estadoCompra(config, id, stripe) {
  if (!sesionId.test(id ?? '') || !id.startsWith(`cs_${config.modo}_`)) throw new CheckoutError(404, 'Compra no encontrada.');
  const sesion = await stripe.checkout.sessions.retrieve(id);
  const referencia = sesion.metadata?.ferra_order;
  if (!intento.test(referencia ?? '') || sesion.metadata?.ferra_checkout !== 'inventario_001') throw new CheckoutError(404, 'Compra no encontrada.');
  return { referencia, pagada: sesion.payment_status === 'paid' };
}

export async function comprobarPago(sesion, pedido, stripe) {
  const esperado = pedido.checkout;
  const lineas = {};
  let importe = 0;
  const items = await stripe.checkout.sessions.listLineItems(sesion.id, { limit: 20, expand: ['data.price.product'] });
  for (const item of items.data) {
    const codigo = item.price?.product?.metadata?.sku;
    if (!producto(codigo ?? '') || lineas[codigo] || item.quantity !== pedido.lineas[codigo]
        || item.price.currency !== 'eur' || item.price.unit_amount !== esperado.precio
        || item.amount_subtotal !== item.quantity * esperado.precio || item.amount_discount !== 0) {
      throw new CheckoutError(409, 'Las líneas cobradas no coinciden con la reserva.');
    }
    lineas[codigo] = item.quantity;
    importe += item.amount_subtotal;
  }
  const detalles = sesion.total_details;
  if (items.has_more || Object.keys(lineas).length !== Object.keys(pedido.lineas).length || sesion.currency !== 'eur'
      || sesion.client_reference_id !== pedido.referencia || sesion.amount_subtotal !== importe || detalles?.amount_discount !== 0
      || sesion.shipping_cost?.amount_total !== esperado.envio || sesion.amount_total !== importe + esperado.envio
      || !Number.isInteger(detalles?.amount_tax) || (esperado.fiscalidad === 'stripe_tax' && sesion.automatic_tax?.status !== 'complete')) {
    throw new CheckoutError(409, 'El importe cobrado no coincide con la reserva.');
  }
  const pago = { sesion: sesion.id, ingreso_neto: sesion.amount_total - detalles.amount_tax, gastos: 0 };
  const transaccion = sesion.payment_intent?.latest_charge?.balance_transaction;
  if (transaccion?.currency === 'eur' && Number.isInteger(transaccion.fee)) pago.comision_stripe = transaccion.fee;
  return pago;
}

async function procesarSesion(config, env, stripe, id, tipo) {
  const sesion = await stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge.balance_transaction'] });
  const referencia = sesion.metadata?.ferra_order;
  if (!intento.test(referencia ?? '') || sesion.metadata?.ferra_checkout !== 'inventario_001') return;
  const ruta = rutaPedido(referencia);
  const pedido = await inventario(config, env, ruta);
  if (!pedido.checkout || (pedido.sesion_checkout && pedido.sesion_checkout !== id)) throw new CheckoutError(409, 'La sesión no coincide con la reserva.');
  if (sesion.status === 'expired' && sesion.payment_status === 'unpaid') {
    await inventario(config, env, `${ruta}/cancelacion`, 'PUT', { motivo: 'expirado', sesion: id });
    return;
  }
  if (tipo === 'checkout.session.async_payment_failed' && sesion.payment_status === 'unpaid') {
    await inventario(config, env, `${ruta}/cancelacion`, 'PUT', { motivo: 'pago_fallido', sesion: id });
    return;
  }
  if (sesion.payment_status !== 'paid' || sesion.status !== 'complete') return;
  await inventario(config, env, `${ruta}/pago`, 'PUT', await comprobarPago(sesion, pedido, stripe));
  if (tipo === 'charge.refunded') {
    const cargo = sesion.payment_intent.latest_charge;
    if (!cargo.refunded || cargo.amount_refunded !== sesion.amount_total) return;
    const reembolsos = await stripe.refunds.list({ charge: cargo.id, limit: 100 });
    const brutoConfirmado = reembolsos.data.filter((reembolso) => reembolso.status === 'succeeded').reduce((suma, reembolso) => suma + reembolso.amount, 0);
    if (!reembolsos.has_more && brutoConfirmado === sesion.amount_total) {
      await inventario(config, env, `${ruta}/reembolsos`, 'POST', {
        id: `total:${cargo.id}`, reembolso: sesion.amount_total - sesion.total_details.amount_tax,
      });
    }
  }
}

export async function procesarEvento(config, env, stripe, evento) {
  if (evento.livemode !== (config.modo === 'live') || evento.account) throw new CheckoutError(400, 'Evento de otra cuenta o entorno.');
  await verificarCuenta(stripe, env);
  const objeto = evento.data.object;
  switch (evento.type) {
    case 'checkout.session.completed':
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
      await procesarSesion(config, env, stripe, objeto.id, evento.type);
      break;
    case 'charge.updated':
    case 'charge.refunded': {
      if (objeto.metadata?.ferra_checkout !== 'inventario_001' || typeof objeto.payment_intent !== 'string') return;
      const sesiones = await stripe.checkout.sessions.list({ payment_intent: objeto.payment_intent, limit: 2 });
      if (sesiones.data.length === 1) await procesarSesion(config, env, stripe, sesiones.data[0].id, evento.type);
      break;
    }
  }
}
