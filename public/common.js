export const formatTicket = (number) => String(number).padStart(3, '0');
export const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dateText = new Intl.DateTimeFormat('es-EC', { dateStyle: 'long', timeZone: 'UTC' });
export const stateLabel = { esperando: 'En espera', atendiendo: 'En atención', completado: 'Completado' };

export async function api(path, payload, signal) {
  let response;
  try {
    response = await fetch(path, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
      ...(payload === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      }),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Se perdió la conexión. Vuelve a intentar.', { cause: error });
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error('El servidor no respondió como se esperaba. Vuelve a intentar.', { cause: error });
  }
  if (!response.ok) throw Object.assign(new Error(data.error || 'Ocurrió un error. Vuelve a intentar.'), { status: response.status });
  return data;
}

export function element(tag, className, content) {
  const node = document.createElement(tag);
  node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

export function requestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
