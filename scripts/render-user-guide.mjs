import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, relative, extname, isAbsolute } from 'node:path';
import MarkdownIt from 'markdown-it';

const root = resolve(import.meta.dirname, '..');
const docs = resolve(root, 'docs');
const source = readFileSync(resolve(docs, 'USER-GUIDE.md'), 'utf8');
const catalog = JSON.parse(readFileSync(resolve(docs, 'user-guide-hotspots.json'), 'utf8'));
const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
const edition = source.match(/^适用版本：(\d+\.\d+\.\d+) · 更新日期：(\d{4}-\d{2}-\d{2})\s*$/m);
if (!edition || edition[1] !== version) throw new Error('Manual date/version does not match the release.');
const date = edition[2];
const md = new MarkdownIt({ html: false, linkify: false });
const escape = md.utils.escapeHtml;
const tokens = md.parse(source.replace(edition[0], ''), {});
const headings = [], figures = new Map();

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(value => Number.isFinite(value) && value >= 0 && value <= 100);
}

for (const [index, token] of tokens.entries()) {
  if (token.type === 'heading_open' && token.tag === 'h2') {
    const id = `section-${headings.length + 1}`;
    token.attrSet('id', id);
    token.attrSet('tabindex', '-1');
    headings.push({ id, label: tokens[index + 1].content });
  }
  if (token.type === 'heading_open' && token.tag === 'h3') {
    token.attrSet('id', tokens[index + 1].content.toLowerCase().replace(/\s+/g, '-').replace(/[，、。]/g, ''));
    token.attrSet('tabindex', '-1');
  }
  for (const child of token.children || []) {
    if (child.type !== 'image') continue;
    const src = child.attrGet('src');
    const file = resolve(docs, src);
    const within = relative(resolve(docs, 'images'), file);
    if (within.startsWith('..') || isAbsolute(within)) throw new Error(`Image outside docs/images: ${src}`);
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()];
    const number = Number(tokens[index + 3]?.content.match(/^\*?图\s*(\d+)/)?.[1]);
    const scene = catalog.screens[src];
    if (!mime || !number || figures.has(number) || !scene) throw new Error(`Missing or duplicate figure metadata: ${src}`);
    const { width, height, hotspots } = scene;
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 || !Array.isArray(hotspots) || !hotspots.length) {
      throw new Error(`Missing image size or hotspots: ${src}`);
    }
    for (const hotspot of hotspots) {
      if (!validPoint(hotspot.point) || !validPoint(hotspot.marker)
        || ![hotspot.title, hotspot.action, hotspot.result].every(value => typeof value === 'string' && value.trim())) {
        throw new Error(`Invalid hotspot: ${src}`);
      }
    }
    figures.set(number, { number, path: src, alt: child.content, width, height, hotspots });
    child.attrSet('src', `data:${mime};base64,${readFileSync(file).toString('base64')}`);
    child.attrSet('data-figure', String(number));
    child.attrSet('width', String(width));
    child.attrSet('height', String(height));
    child.attrSet('decoding', 'async');
    if (number > 2) child.attrSet('loading', 'lazy');
  }
}
if (figures.size !== Object.keys(catalog.screens).length) throw new Error('The manual and screenshot catalog must match.');

function renderFigure(_match, image, number, caption) {
  const figure = figures.get(Number(number));
  const markers = figure.hotspots.map(({ point, marker, title, action, result }, index) => {
    const label = index + 1;
    const template = `hotspot-${number}-${label}`;
    const x = marker[0] - point[0];
    const y = (marker[1] - point[1]) * figure.height / figure.width;
    const length = Math.hypot(x, y).toFixed(3);
    const angle = (Math.atan2(y, x) * 180 / Math.PI).toFixed(3);
    return `<span class="hotspot-target" aria-hidden="true" style="--x:${point[0]}%;--y:${point[1]}%;--length:${length}%;--angle:${angle}deg"></span>
<button type="button" class="hotspot" data-hotspot="${template}" aria-label="${label} ${escape(title)}" aria-expanded="false" aria-controls="guide-note" style="--x:${marker[0]}%;--y:${marker[1]}%"><span>${label}</span><b>${escape(title)}</b></button>
<template id="${template}"><strong class="note-title">${escape(title)}</strong><p>${escape(action)}</p><p class="note-result">${escape(result)}</p></template>`;
  }).join('\n');
  return `<figure id="figure-${number}" class="guide-figure${figure.width >= 2000 ? ' guide-wide' : ''}">
<div class="figure-stage"><div class="figure-frame" style="--figure-width:${Math.ceil(figure.width / 2)}px">
<button class="figure-zoom" type="button" aria-label="放大图 ${number} · ${escape(figure.alt)}" aria-haspopup="dialog">${image}</button>
${markers}</div></div>
<figcaption>${caption}</figcaption></figure>`;
}

const body = md.renderer.render(tokens, md.options, {}).replace(
  /<p>(<img [^>]+data-figure="(\d+)"[^>]*>)<\/p>\s*<p><em>(图\s*\d+[\s\S]*?)<\/em><\/p>/g,
  renderFigure,
);
if ((body.match(/<figure /g) || []).length !== figures.size) throw new Error('Every figure requires a caption.');
const firstChapter = body.indexOf('<h2 ');
const sections = body.slice(firstChapter).split(/(?=<h2 )/).map(section => `<section class="chapter">${section}</section>`).join('\n');
const css = readFileSync(resolve(docs, 'user-guide-reader.css'), 'utf8').replaceAll('\r\n', '\n');
const readerScript = readFileSync(resolve(docs, 'user-guide-reader.js'), 'utf8').replaceAll('\r\n', '\n');
const logo = `data:image/png;base64,${readFileSync(resolve(root, 'icons/icon-48.png')).toString('base64')}`;
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>UNK AI 操作手册 · ${escape(version)}</title>
<link rel="icon" href="${logo}">
<style>${css}</style></head><body>
<a class="skip-link" href="#guide-content">跳到正文</a>
<header class="masthead"><a class="brand" href="#guide-content"><img src="${logo}" width="30" height="30" alt="" /> UNK AI</a><span class="edition">适用版本：${escape(version)} <span aria-hidden="true">·</span> ${escape(date)}</span></header>
<div class="layout"><aside class="toc" aria-label="操作手册目录">
<details class="toc-disclosure" open>
<summary class="toc-toggle"><span>目录</span><span class="toc-current"></span></summary>
<div class="toc-menu"><p class="toc-title">按场景查找</p><nav aria-label="章节">${headings.map(({ id, label }) => `<a href="#${id}">${escape(label)}</a>`).join('\n')}</nav></div>
</details></aside>
<main id="guide-content" tabindex="-1"><section class="guide-intro">${body.slice(0, firstChapter)}
<p class="interaction-hint"><span class="hint-marker" aria-hidden="true">1</span> 点击截图放大，点击编号查看操作说明。用 Tab 切换，按 Esc 关闭。</p></section>
${sections}<footer class="guide-footer">截图来自当前扩展，示例回答用于演示结果与操作。图片已嵌入，可离线阅读。</footer></main></div>
<aside class="guide-note" id="guide-note" aria-label="截图操作说明" hidden><button type="button" class="note-close" aria-label="关闭说明">×</button><div class="note-content" aria-live="polite"></div></aside>
<dialog class="viewer" aria-labelledby="viewer-title">
<div class="viewer-tools"><strong id="viewer-title"></strong><button type="button" class="viewer-size">原图大小</button><button type="button" class="viewer-close" autofocus>关闭</button></div>
<div class="viewer-scroll" tabindex="0" role="region" aria-label="放大后的截图"></div>
</dialog>
<script id="guide-reader">${readerScript}</script>
</body></html>
`;
writeFileSync(resolve(docs, 'USER-GUIDE.html'), html);
mkdirSync(resolve(root, 'output'), { recursive: true });
const report = { version, date, screenshotBundle: catalog.bundle, sections: headings, figures: [...figures.values()], embeddedImages: figures.size,
  hotspots: [...figures.values()].reduce((count, image) => count + image.hotspots.length, 0), bytes: Buffer.byteLength(html) };
writeFileSync(resolve(root, 'output/user-guide-render-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ version, sections: headings.length, figures: figures.size, hotspots: report.hotspots, bytes: report.bytes }));
