const estado = document.querySelector('#estado');
const formulario = document.querySelector('form');
const seleccion = formulario.elements.sku;
const cantidad = formulario.elements.cantidad;
const boton = formulario.querySelector('button');
const params = new URLSearchParams(location.search);
const moneda = new Intl.NumberFormat('es-ES', { currency: 'EUR', style: 'currency' });
let ficha;

function mostrarImportes() {
  const variante = ficha.variantes.find(({ sku }) => sku === seleccion.value);
  cantidad.max = variante.limite;
  if (Number(cantidad.value) > variante.limite) cantidad.value = variante.limite;
  const subtotal = ficha.precio * Number(cantidad.value);
  for (const [id, importe] of Object.entries({ subtotal, envio: ficha.envio, total: subtotal + ficha.envio })) {
    document.getElementById(id).textContent = moneda.format(importe / 100);
  }
}

function intentoDeCompra(sku, unidades) {
  const clave = `ferra-checkout-${sku}-${unidades}`;
  return { clave, intento: sessionStorage.getItem(clave) ?? `fr-${crypto.randomUUID()}` };
}

async function cargar() {
  const sesion = params.get('sesion');
  const url = sesion ? `/api/checkout?sesion=${encodeURIComponent(sesion)}` : '/api/checkout';
  const respuesta = await fetch(url);
  const datos = await respuesta.json();
  if (!respuesta.ok) throw new Error(datos.error);
  if (sesion) {
    document.querySelector('h1').textContent = datos.pagada ? 'Pago confirmado' : 'Pago en comprobación';
    estado.textContent = datos.pagada ? `Referencia ${datos.referencia}` : 'Puedes volver a consultar el estado desde esta página.';
    return;
  }
  if (!datos.abierto || datos.variantes.length === 0) {
    estado.textContent = 'La compra se abrirá próximamente.';
    return;
  }
  ficha = datos;
  for (const variante of ficha.variantes) seleccion.add(new Option(variante.nombre, variante.sku));
  document.querySelector('#campo-acceso').hidden = !ficha.acceso;
  formulario.elements.acceso.required = ficha.acceso;
  estado.textContent = ficha.prueba ? 'Modo de prueba de Stripe.' : '';
  if (params.get('cancelado')) estado.textContent = 'Puedes retomar el pago con la misma selección mientras siga abierta la reserva.';
  formulario.hidden = false;
  mostrarImportes();
}

formulario.addEventListener('input', () => { if (ficha) mostrarImportes(); });
formulario.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  boton.disabled = true;
  estado.textContent = 'Preparando el pago…';
  const unidades = Number(cantidad.value);
  const { clave, intento } = intentoDeCompra(seleccion.value, unidades);
  sessionStorage.setItem(clave, intento);
  try {
    const respuesta = await fetch('/api/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intento, sku: seleccion.value, cantidad: unidades, acceso: formulario.elements.acceso.value }),
    });
    const datos = await respuesta.json();
    if (!respuesta.ok) {
      if (respuesta.status === 409) sessionStorage.removeItem(clave);
      throw new Error(datos.error);
    }
    const destino = new URL(datos.url);
    if (destino.origin !== 'https://checkout.stripe.com') throw new Error('Stripe no devolvió un enlace de pago válido.');
    location.assign(destino.href);
  } catch (error) {
    estado.textContent = error.message || 'El checkout está temporalmente indisponible.';
    boton.disabled = false;
  }
});

cargar().catch((error) => { estado.textContent = error.message || 'No pudimos consultar la disponibilidad.'; });
