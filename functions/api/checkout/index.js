import { CheckoutError, configuracion, estadoCompra, iniciarCheckout, inventario, json, producto, respuestaError, stripePara } from '../../checkout/servicio.js';

export async function onRequestGet({ env, request }) {
  const config = configuracion(env);
  if (!config) return json({ abierto: false });
  try {
    const sesion = new URL(request.url).searchParams.get('sesion');
    if (sesion) return json(await estadoCompra(config, sesion, stripePara(env)));
    const stock = await inventario(config, env, '/disponibilidad');
    return json({
      abierto: stock.conciliado && stock.cupo_total_compartido > 0,
      precio: config.precio, envio: config.envio, prueba: config.modo === 'test', acceso: Boolean(env.FERRA_CHECKOUT_ACCESS_CODE),
      variantes: Object.entries(stock.por_sku).filter(([codigo, cantidad]) => producto(codigo) && cantidad > 0)
        .map(([codigo, cantidad]) => ({ sku: codigo, nombre: producto(codigo), limite: Math.min(cantidad, 5) })),
    });
  } catch (error) { return respuestaError(error); }
}

export async function onRequestPost({ env, request }) {
  try {
    const config = configuracion(env);
    if (!config) throw new CheckoutError(503, 'La compra todavía no está abierta.');
    if (request.headers.get('Origin') !== config.origen || !request.headers.get('Content-Type')?.startsWith('application/json')) {
      throw new CheckoutError(403, 'Abre el checkout desde la web de FERRA.');
    }
    const texto = await request.text();
    if (texto.length > 2000) throw new CheckoutError(413, 'La solicitud es demasiado grande.');
    let datos;
    try { datos = JSON.parse(texto); }
    catch { throw new CheckoutError(422, 'La solicitud de compra está incompleta.'); }
    return json({ url: await iniciarCheckout(config, env, datos) });
  } catch (error) { return respuestaError(error); }
}
