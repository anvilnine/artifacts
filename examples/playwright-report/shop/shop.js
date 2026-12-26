const count = document.getElementById('count');
const wrap = document.getElementById('wrap');
const total = document.getElementById('total');
const message = document.getElementById('message');

function price() {
  const boats = Number(count.value) * 4;
  // The bug that the failing test finds: five boats should get the discount too.
  const discount = Number(count.value) > 5 ? boats * 0.1 : 0;
  return boats - discount + (wrap.checked ? 2 : 0);
}

function show() {
  total.textContent = `$${price().toFixed(2)}`;
}

document.querySelector('form').addEventListener('input', show);
document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault();
  message.textContent = Number(count.value) > 0 ? `Order placed. You pay ${total.textContent}.` : 'Choose at least one boat.';
});
show();
