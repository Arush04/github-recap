export const CARD_COLORS = { night: '#14121f', paper: '#f4f1ff', muted: '#a8a2c2', violet: '#5b3df5', mint: '#35e0a1', coral: '#ff6a4d', sun: '#ffc93d', sky: '#6cc5ff', pink: '#ff8ac4', added: '#3fb950', deleted: '#f0665e' };
const MARGIN = 72;
const STAT_TOP = 610;
const STAT_ROW = 128;
const MONO = '"Martian Mono", monospace';

function fitText(ctx, text, maxWidth, weight, size, minSize) {
  for (let px = size; px > minSize; px -= 2) {
    ctx.font = `${weight} ${px}px ${MONO}`;
    if (ctx.measureText(text).width <= maxWidth) return text;
  }
  ctx.font = `${weight} ${minSize}px ${MONO}`;
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function drawGraph(ctx) {
  const lanes = [
    [CARD_COLORS.violet, 'M 800 -20 V 420 C 800 520 1000 480 1000 580 V 620'],
    [CARD_COLORS.coral, 'M 900 -20 V 160 C 900 260 800 240 800 340'],
    [CARD_COLORS.sun, 'M 1000 -20 V 240 C 1000 330 900 330 900 420 V 520'],
  ];
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  for (const [color, path] of lanes) { ctx.strokeStyle = color; ctx.stroke(new Path2D(path)); }
  for (const [x, y, color] of [[800, 90, CARD_COLORS.violet], [900, 120, CARD_COLORS.coral], [1000, 180, CARD_COLORS.sun], [800, 400, CARD_COLORS.violet], [900, 520, CARD_COLORS.sun]]) {
    ctx.beginPath(); ctx.arc(x, y, 22, 0, Math.PI * 2);
    ctx.fillStyle = CARD_COLORS.night; ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 12; ctx.stroke();
  }
}

export async function drawCard(canvas, model) {
  // Canvas text falls back silently if the face is not loaded yet.
  await document.fonts.load(`800 60px ${MONO}`);
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const inner = width - MARGIN * 2;
  ctx.fillStyle = CARD_COLORS.night;
  ctx.fillRect(0, 0, width, height);
  drawGraph(ctx);

  ctx.textBaseline = 'alphabetic';
  ctx.fontStretch = 'extra-condensed';
  ctx.letterSpacing = '-2px';
  ctx.fillStyle = CARD_COLORS.muted;
  ctx.font = `500 30px ${MONO}`;
  ctx.fillText('$ git recap', MARGIN, 120);
  ctx.fillStyle = CARD_COLORS.paper;
  ctx.letterSpacing = '-10px';
  ctx.font = `800 210px ${MONO}`;
  ctx.fillText(String(model.year), MARGIN - 8, 330);
  ctx.letterSpacing = '-2px';
  ctx.fillStyle = CARD_COLORS.muted;
  ctx.fillText(fitText(ctx, model.kicker, 620, 500, 34, 22), MARGIN, 420);
  ctx.fillStyle = CARD_COLORS.mint;
  ctx.fillText(fitText(ctx, model.title, 640, 800, 64, 34), MARGIN, 490);

  model.stats.forEach(([label, value, color], index) => {
    const x = MARGIN + (index % 2) * (inner / 2);
    const y = STAT_TOP + Math.floor(index / 2) * STAT_ROW;
    ctx.fillStyle = color;
    ctx.fillText(fitText(ctx, value, inner / 2 - 40, 800, 68, 30), x, y);
    ctx.fillStyle = CARD_COLORS.muted;
    ctx.font = `500 26px ${MONO}`;
    ctx.fillText(label, x, y + 46);
  });

  ctx.fillStyle = CARD_COLORS.violet;
  ctx.fillRect(0, 1090, width, height - 1090);
  ctx.fillStyle = '#d8d0ff';
  ctx.fillText(fitText(ctx, model.credit, inner, 500, 28, 18), MARGIN, 1160);
  ctx.fillStyle = '#fff';
  ctx.fillText(fitText(ctx, model.personality.name, inner, 800, 76, 40), MARGIN, 1250);
  ctx.fillStyle = '#d8d0ff';
  ctx.fillText(fitText(ctx, model.personality.evidence, inner, 500, 26, 16), MARGIN, 1304);
}

export function downloadCard(canvas, model) {
  canvas.toBlob((blob) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = model.fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }, 'image/png');
}
