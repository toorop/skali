/**
 * Generates a 1200x630 OpenGraph JPEG card directly in the browser via HTML5 Canvas
 * whenever an admin updates a video's title or cover thumbnail.
 */
export async function generateOgCardBlob(
  thumbUrl: string,
  title: string,
  siteName = 'Skali',
): Promise<Blob | null> {
  try {
    const img = await loadImage(thumbUrl);
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // 1. Object-cover crop of the cover thumbnail
    const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
    const canvasRatio = W / H;
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (imgRatio > canvasRatio) {
      sw = img.naturalHeight * canvasRatio;
      sx = (img.naturalWidth - sw) / 2;
    } else {
      sh = img.naturalWidth / canvasRatio;
      sy = (img.naturalHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);

    // 2. Cinema gradient scrim
    const scrim = ctx.createLinearGradient(0, 0, 0, H);
    scrim.addColorStop(0, 'rgba(11, 12, 15, 0.38)');
    scrim.addColorStop(0.28, 'rgba(11, 12, 15, 0.06)');
    scrim.addColorStop(0.56, 'rgba(11, 12, 15, 0.35)');
    scrim.addColorStop(1, 'rgba(11, 12, 15, 0.92)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, W, H);

    // 3. Top-left Skali V5 badge
    drawSiteBadge(ctx, siteName);

    // 4. Centered translucent amber Play circle (above bottom title area)
    ctx.save();
    ctx.translate(W / 2, 268);
    ctx.beginPath();
    ctx.arc(0, 0, 54, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(11, 12, 15, 0.68)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.stroke();

    const playGrad = ctx.createLinearGradient(-16, -24, 28, 24);
    playGrad.addColorStop(0, '#FBBF24');
    playGrad.addColorStop(1, '#F59E0B');
    ctx.fillStyle = playGrad;
    ctx.beginPath();
    ctx.moveTo(-13, -20);
    ctx.lineTo(25, 0);
    ctx.lineTo(-13, 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 5. Wrapped video title along bottom-left
    const cleanTitle = title.trim();
    if (cleanTitle) {
      ctx.save();
      ctx.font = '700 46px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#F3F4F6';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;

      const lines = wrapCanvasLines(ctx, cleanTitle, W - 104, 2);
      const lineHeight = 56;
      const startY = H - 46 - (lines.length - 1) * lineHeight;
      lines.forEach((line, idx) => {
        ctx.fillText(line, 52, startY + idx * lineHeight);
      });
      ctx.restore();
    }

    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.88),
    );
  } catch {
    return null;
  }
}

/**
 * Generates a 1200x630 OpenGraph JPEG card for the site's default preview using
 * the admin's configured site name and short tagline (up to 80 chars).
 */
export async function generateSiteOgCardBlob(
  siteName: string,
  tagline: string,
): Promise<Blob | null> {
  try {
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // 1. Dark cinema background + warm amber glow
    ctx.fillStyle = '#0B0C0F';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(540, 290, 20, 540, 290, 620);
    glow.addColorStop(0, 'rgba(245, 158, 11, 0.18)');
    glow.addColorStop(0.5, 'rgba(30, 32, 40, 0.35)');
    glow.addColorStop(1, 'rgba(11, 12, 15, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Subtle inner frame
    roundRect(ctx, 28, 28, W - 56, H - 56, 28);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const cleanName = (siteName || 'Skali').trim().slice(0, 40);
    const cleanTagline = (tagline || 'Galerie vidéo').trim().slice(0, 80);

    // Pick title font size cleanly based on length
    const titleSize = cleanName.length > 22 ? 62 : cleanName.length > 14 ? 82 : 112;
    ctx.font = `700 ${titleSize}px Inter, system-ui, -apple-system, sans-serif`;
    const titleW = Math.min(ctx.measureText(cleanName).width, 640);

    ctx.font = '500 34px Inter, system-ui, -apple-system, sans-serif';
    const tagLines = cleanTagline ? wrapCanvasLines(ctx, cleanTagline, 640, 2) : [];
    const tagMaxW = tagLines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);

    const tileSize = 232;
    const gap = 48;
    const textColW = Math.max(titleW, tagMaxW, 240);
    const totalW = tileSize + gap + textColW;
    const startX = Math.max(84, Math.round((W - totalW) / 2));
    const tileY = Math.round((H - tileSize) / 2);

    // 2. Skali V5 icon tile
    const tileGrad = ctx.createLinearGradient(startX, tileY, startX + tileSize, tileY + tileSize);
    tileGrad.addColorStop(0, '#1A1D25');
    tileGrad.addColorStop(1, '#111318');
    roundRect(ctx, startX, tileY, tileSize, tileSize, 50);
    ctx.fillStyle = tileGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.translate(startX, tileY);
    ctx.scale(tileSize / 512, tileSize / 512);
    ctx.strokeStyle = '#F3F4F6';
    ctx.lineWidth = 25;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(304, 108);
    ctx.lineTo(102, 302);
    ctx.moveTo(208, 108);
    ctx.lineTo(410, 302);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(146, 256);
    ctx.lineTo(146, 388);
    ctx.lineTo(366, 388);
    ctx.lineTo(366, 256);
    ctx.stroke();

    const playGrad = ctx.createLinearGradient(222, 244, 314, 340);
    playGrad.addColorStop(0, '#FBBF24');
    playGrad.addColorStop(1, '#F59E0B');
    ctx.fillStyle = playGrad;
    ctx.beginPath();
    ctx.moveTo(222, 244);
    ctx.lineTo(314, 292);
    ctx.lineTo(222, 340);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 3. Site name + amber accent rule + tagline
    const tx = startX + tileSize + gap;
    const textBlockH = titleSize + 24 + 7 + (tagLines.length > 0 ? 20 + tagLines.length * 44 : 0);
    let cursorY = Math.round((H - textBlockH) / 2) + Math.round(titleSize * 0.85);

    ctx.font = `700 ${titleSize}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = '#F3F4F6';
    ctx.fillText(cleanName, tx, cursorY, W - tx - 72);

    cursorY += 24;
    const barGrad = ctx.createLinearGradient(tx, cursorY, tx + 108, cursorY);
    barGrad.addColorStop(0, '#FBBF24');
    barGrad.addColorStop(1, '#F59E0B');
    roundRect(ctx, tx, cursorY, 108, 7, 3.5);
    ctx.fillStyle = barGrad;
    ctx.fill();

    if (tagLines.length > 0) {
      ctx.font = '500 34px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#A1A1AA';
      cursorY += 52;
      tagLines.forEach((line, idx) => {
        ctx.fillText(line, tx, cursorY + idx * 44, W - tx - 72);
      });
    }

    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9),
    );
  } catch {
    return null;
  }
}

/**
 * Generates a 1200x630 OpenGraph JPEG card dedicated to a Collection,
 * showing the collection title, video count badge, and optional cover thumbnail.
 */
export async function generateCollectionOgCardBlob(
  title: string,
  badgeLabel: string,
  coverThumbUrl: string | null,
  siteName = 'Skali',
): Promise<Blob | null> {
  try {
    const W = 1200;
    const H = 630;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (coverThumbUrl) {
      try {
        const img = await loadImage(coverThumbUrl);
        const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
        const canvasRatio = W / H;
        let sx = 0;
        let sy = 0;
        let sw = img.naturalWidth;
        let sh = img.naturalHeight;
        if (imgRatio > canvasRatio) {
          sw = img.naturalHeight * canvasRatio;
          sx = (img.naturalWidth - sw) / 2;
        } else {
          sh = img.naturalWidth / canvasRatio;
          sy = (img.naturalHeight - sh) / 2;
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
      } catch {
        ctx.fillStyle = '#0B0C0F';
        ctx.fillRect(0, 0, W, H);
      }
    } else {
      ctx.fillStyle = '#0B0C0F';
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(880, 200, 30, 880, 200, 620);
      glow.addColorStop(0, 'rgba(245, 158, 11, 0.22)');
      glow.addColorStop(0.55, 'rgba(30, 32, 40, 0.35)');
      glow.addColorStop(1, 'rgba(11, 12, 15, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
    }

    // Cinema gradient scrim
    const scrim = ctx.createLinearGradient(0, 0, 0, H);
    scrim.addColorStop(0, 'rgba(11, 12, 15, 0.42)');
    scrim.addColorStop(0.42, 'rgba(11, 12, 15, 0.28)');
    scrim.addColorStop(1, 'rgba(11, 12, 15, 0.94)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, W, H);

    // Top-left site badge
    drawSiteBadge(ctx, siteName);

    // Bottom collection title + amber collection pill
    const cleanTitle = title.trim();
    ctx.save();
    ctx.font = '700 56px Inter, system-ui, -apple-system, sans-serif';
    const lines = cleanTitle ? wrapCanvasLines(ctx, cleanTitle, W - 104, 2) : ['Collection'];
    const lineHeight = 66;
    const titleStartY = H - 54 - (lines.length - 1) * lineHeight;

    // Collection pill badge just above title
    const pillText = badgeLabel.toUpperCase();
    ctx.font = '700 18px Inter, system-ui, -apple-system, sans-serif';
    const pillW = Math.round(ctx.measureText(pillText).width + 32);
    const pillH = 36;
    const pillX = 52;
    const pillY = titleStartY - 66 - pillH;
    roundRect(ctx, pillX, pillY, pillW, pillH, 18);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#FCD34D';
    ctx.fillText(pillText, pillX + 16, pillY + 24);

    // Title text
    ctx.font = '700 56px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#F3F4F6';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 3;
    lines.forEach((line, idx) => {
      ctx.fillText(line, 52, titleStartY + idx * lineHeight);
    });
    ctx.restore();

    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.88),
    );
  } catch {
    return null;
  }
}

function drawSiteBadge(ctx: CanvasRenderingContext2D, siteName: string) {
  ctx.save();
  ctx.font = '600 22px Inter, system-ui, -apple-system, sans-serif';
  const label = siteName.slice(0, 24);
  const textW = ctx.measureText(label).width;
  const badgeW = Math.round(68 + textW);
  const badgeH = 48;
  const bx = 44;
  const by = 36;

  // Rounded pill
  roundRect(ctx, bx, by, badgeW, badgeH, 12);
  ctx.fillStyle = 'rgba(11, 12, 15, 0.65)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.stroke();

  // Mini Skali V5 mark inside badge
  ctx.save();
  ctx.translate(bx + 12, by + 8);
  ctx.scale(32 / 512, 32 / 512);
  ctx.strokeStyle = '#F3F4F6';
  ctx.lineWidth = 30;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(304, 108);
  ctx.lineTo(102, 302);
  ctx.moveTo(208, 108);
  ctx.lineTo(410, 302);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(146, 256);
  ctx.lineTo(146, 388);
  ctx.lineTo(366, 388);
  ctx.lineTo(366, 256);
  ctx.stroke();

  ctx.fillStyle = '#F59E0B';
  ctx.beginPath();
  ctx.moveTo(222, 244);
  ctx.lineTo(314, 292);
  ctx.lineTo(222, 340);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#F3F4F6';
  ctx.fillText(label, bx + 54, by + 32);
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines) {
        break;
      }
    }
  }
  if (lines.length < maxLines && current) {
    lines.push(current);
  }

  // Ellipsis if truncated
  const consumed = lines.join(' ');
  const full = words.join(' ');
  if (lines.length > 0 && (consumed.length < full.length || ctx.measureText(lines[lines.length - 1]!).width > maxWidth)) {
    let last = lines[lines.length - 1]!;
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = `${last}…`;
  }

  return lines;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}
