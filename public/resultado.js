import { api, dateText } from './common.js';

const button = document.getElementById('print');
const date = document.getElementById('date');
const token = location.pathname.split('/').at(-1);
button.addEventListener('click', () => window.print());
try {
  const result = await api(`/api/resultado/${token}`);
  document.getElementById('exam').textContent = result.examen;
  date.textContent = dateText.format(new Date(result.fecha));
  document.getElementById('value').textContent = `${result.valor} ${result.unidad}`;
  document.getElementById('measurement').hidden = false;
  button.hidden = false;
  if (new URLSearchParams(location.search).has('imprimir')) window.print();
} catch (error) {
  date.textContent = error.message;
}
