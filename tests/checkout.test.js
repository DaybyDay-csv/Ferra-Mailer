import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comprobarPago, configuracion, validarSolicitud } from '../functions/checkout/servicio.js';

const datos = {
  FERRA_CHECKOUT_MODE: 'test', FERRA_CHECKOUT_ORIGIN: 'http://127.0.0.1:8752', FERRA_INVENTARIO_URL: 'http://127.0.0.1:8751/api/inventario/tienda',
  FERRA_INVENTARIO_TOKEN: 'inventario-prueba', STRIPE_SECRET_KEY: 'sk_test_', STRIPE_ACCOUNT_ID: 'acct_mock', STRIPE_WEBHOOK_SECRET: 'firma-prueba',
  FERRA_CHECKOUT_ACCESS_CODE: 'acceso-prueba', FERRA_CHECKOUT_SHIPPING_CENTS: '0',
};

test('la tienda cierra ante entornos incompletos y requiere acceso para pruebas', () => {
  assert.equal(configuracion({}), null);
  assert.equal(configuracion({ ...datos, FERRA_CHECKOUT_ACCESS_CODE: '' }), null);
  assert.equal(configuracion({ ...datos, FERRA_CHECKOUT_MODE: 'live' }), null);
  assert.equal(configuracion(datos).envio, 0);
});

test('el servidor fija precio y envío e ignora importes manipulados por el cliente', () => {
  const solicitud = { sku: 'SAND-DORADO-S', cantidad: 1, acceso: 'acceso-prueba', intento: 'fr-41c2b145-3182-4946-9182-8efc35850fc1', precio: 1 };
  const conf = configuracion(datos);
  assert.equal(validarSolicitud(solicitud, conf, datos).reserva.checkout.precio, 4500);
  assert.throws(() => validarSolicitud({ ...solicitud, acceso: 'otro' }, conf, datos), { status: 403 });
  assert.throws(() => validarSolicitud({ ...solicitud, cantidad: 6 }, conf, datos), { status: 422 });
});

test('valida SKU y cobro canónico y toma la comisión del saldo de Stripe', async () => {
  const sesion = {
    id: 'cs_test_prueba', currency: 'eur', client_reference_id: 'fr-prueba', amount_subtotal: 4500, amount_total: 4500,
    total_details: { amount_discount: 0, amount_tax: 781 }, shipping_cost: { amount_total: 0 },
    payment_intent: { latest_charge: { balance_transaction: { currency: 'eur', fee: 167 } } },
  };
  const pedido = { referencia: 'fr-prueba', checkout: { precio: 4500, envio: 0, fiscalidad: 'pruebas' }, lineas: { 'SAND-DORADO-S': 1 } };
  const item = { quantity: 1, amount_subtotal: 4500, amount_discount: 0, price: { currency: 'eur', unit_amount: 4500, product: { metadata: { sku: 'SAND-DORADO-S' } } } };
  const stripe = { checkout: { sessions: { listLineItems: async () => ({ data: [item], has_more: false }) } } };
  assert.deepEqual(await comprobarPago(sesion, pedido, stripe), { sesion: 'cs_test_prueba', ingreso_neto: 3719, gastos: 0, comision_stripe: 167 });
  await assert.rejects(comprobarPago({ ...sesion, amount_total: 4600 }, pedido, stripe), { status: 409 });
});
