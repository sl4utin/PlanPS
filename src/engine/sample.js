import { createDocument, createLayer } from './document.js';
import { canvas } from './raster.js';

export function orbitalPoster() {
  const width = 1200;
  const height = 840;
  function layer(name, draw, options) {
    const surface = canvas(width, height);
    draw(surface.getContext('2d'));
    return createLayer(name, surface, options);
  }

  function sky(context) {
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#101d2c');
    gradient.addColorStop(.58, '#142e3a');
    gradient.addColorStop(1, '#0c1b29');
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);

    const light = context.createRadialGradient(750, 374, 40, 750, 374, 580);
    light.addColorStop(0, '#4b5967b0');
    light.addColorStop(.48, '#384a69a0');
    light.addColorStop(1, '#384a6900');
    context.fillStyle = light;
    context.fillRect(0, 0, width, height);

    let seed = 34267;
    function random() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    const image = context.getImageData(0, 0, width, height);
    for (let index = 0; index < image.data.length; index += 4) {
      const variation = (random() - .5) * 17;
      image.data[index] += variation;
      image.data[index + 1] += variation;
      image.data[index + 2] += variation;
    }
    context.putImageData(image, 0, 0);
    for (let index = 0; index < 140; index++) {
      context.fillStyle = `rgba(188,216,216,${random() * .48})`;
      context.fillRect(32 + random() * (width - 64), 36 + random() * (height - 72), random() + 1, random() + 1);
    }
  }

  function orbitLines(context) {
    context.save();
    context.translate(763, 345);
    context.rotate(-.42);
    for (let step = 0; step < 10; step++) {
      context.strokeStyle = `rgba(166,222,209,${.13 + step * .012})`;
      context.lineWidth = 1;
      context.beginPath();
      context.ellipse(0, 0, 287 + step * 11, 105 + step * 9, 0, 0, 2 * Math.PI);
      context.stroke();
    }
    context.restore();
  }

  function planet(context) {
    const x = 763;
    const y = 345;
    const radius = 194;
    const halo = context.createRadialGradient(x, y, 182, x, y, 236);
    halo.addColorStop(0, '#b1f9d36b');
    halo.addColorStop(1, '#b1f9d300');
    context.fillStyle = halo;
    context.fillRect(x - 237, y - 237, 474, 474);
    const body = context.createLinearGradient(x - radius, y - radius, x + radius * .6, y + radius);
    body.addColorStop(0, '#e0f9be');
    body.addColorStop(.19, '#9dd4ab');
    body.addColorStop(.49, '#448c86');
    body.addColorStop(.77, '#243e55');
    body.addColorStop(1, '#0f1b2f');
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = body;
    context.fill();
    context.save();
    context.clip();
    context.lineWidth = 1.3;
    for (let step = 0; step < 42; step++) {
      const height = 120 + step * 11;
      context.strokeStyle = step % 4 === 0 ? '#e0ffcf58' : '#c6f3d62d';
      context.beginPath();
      context.moveTo(555, height + 30);
      context.bezierCurveTo(728, height - 73, 788, height + 83, 977, height - 42);
      context.stroke();
    }
    context.restore();

    context.save();
    context.translate(x, y);
    context.rotate(-.42);
    for (let step = 0; step < 10; step++) {
      context.strokeStyle = `rgba(187,239,211,${.2 + step * .042})`;
      context.lineWidth = step === 2 ? 2 : 1;
      context.beginPath();
      context.ellipse(0, 0, 287 + step * 11, 105 + step * 9, 0, .26, Math.PI - .26);
      context.stroke();
    }
    context.restore();
  }

  function lettering(context) {
    context.strokeStyle = '#a6ccca75';
    context.lineWidth = 1;
    context.strokeRect(43.5, 39.5, 1113, 761);
    context.beginPath();
    context.moveTo(68, 115);
    context.lineTo(1129, 115);
    context.moveTo(68, 742);
    context.lineTo(1129, 742);
    context.stroke();
    context.fillStyle = '#c9e7df';
    context.font = '19px monospace';
    context.fillText('O R B I T A L   A T L A S', 69, 87);
    context.textAlign = 'right';
    context.fillText('S A T U R N   /   0 6', 1129, 87);
    context.textAlign = 'left';
    context.fillText('OUTER PLANETS', 71, 775);
    context.textAlign = 'right';
    context.fillText('26° 44′ N', 1127, 775);
    context.textAlign = 'left';
    context.fillStyle = '#e7f4db';
    context.font = '700 117px system-ui';
    context.fillText('Тихие', 65, 610);
    context.fillText('орбиты', 62, 713);
  }

  return createDocument('Тихие орбиты', width, height, [
    layer('Космос', sky, { locked: true }),
    layer('Кольца', orbitLines),
    layer('Сатурн', planet),
    layer('Типографика', lettering),
  ]);
}
