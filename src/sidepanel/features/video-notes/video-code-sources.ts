import type { ReadyVideo, VideoCue, VideoTranscript } from './video-request.ts';

type MarkdownToken = ReturnType<MarkdownIt['parse']>[number];

import MarkdownIt from 'markdown-it';
import { isMultiVideoTranscript } from './video-request.ts';
import { citedMultiVideoCues, citedVideoCues } from './video-timestamps.ts';

const markdown = new MarkdownIt({ html: false });
const originalLabel = /^[ \t>*_-]*(?:(?:代码)?来源[ \t*_]*[:：][ \t*_]*)?((?:视频字幕|字幕|视频)原文)(?=\s|[*_[(（。！：:、]|$)/;
const unverifiedLabel = '补充示例（字幕未核实）';
const cueConnector = String.raw`(?:[ \t]*(?:[-–—]+|[~～、,，/]|至|到|和|与|to|and)[ \t]*|[ \t]+)`;
const cueIdPattern = String.raw`\[\[(?:p\d+_)?c\d+\]\]`;
const cueSequence = new RegExp(String.raw`[ \t]*${cueIdPattern}(?:${cueConnector}${cueIdPattern})*`, 'gi');
const firstCueSequence = new RegExp(String.raw`${cueIdPattern}(?:${cueConnector}${cueIdPattern})*`, 'i');
const unverifiedTrailingConnector = /^([ \t>*_-]*(?:(?:代码)?来源[ \t*_]*[:：][ \t*_]*)?补充示例（字幕未核实）[*_]*)[ \t]*[-–—~～、,，/]+[ \t]*$/;

function normalizeLineWrap(text: string) {
  // Keep the contents of quoted strings intact while smoothing line wrapping
  // and indentation in the surrounding code and subtitle text.
  return text.replace(/\r\n?/g, '\n').trim().replace(
    /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[ \t]*(?:\n[ \t]*)+/g,
    part => part.includes('\n') && !/^["'`]/.test(part) ? ' ' : part,
  );
}

function matchesOriginal(code: string, transcript: ReadyVideo, cue: VideoCue) {
  const index = Number(cue.id.slice(1)) - 1;
  const following = [cue.text];
  let previous = cue;
  for (const next of transcript.cues.slice(index + 1, index + 3)) {
    if (next.startMs - previous.endMs > 2000) break;
    following.push(next.text);
    previous = next;
  }
  const source = normalizeLineWrap(following.join('\n'));
  const firstCueLength = normalizeLineWrap(cue.text).length;
  let found = source.indexOf(code);
  const word = (character: string | undefined) => /[a-z\d_$]/i.test(character || '');
  while (found !== -1 && found < firstCueLength) {
    if (!(word(code[0]) && word(source[found - 1]))
      && !(word(code.at(-1)) && word(source[found + code.length]))) return true;
    found = source.indexOf(code, found + 1);
  }
  return false;
}

function verifiedFence(fence: MarkdownToken | null | undefined, label: string, lines: string[], transcript: VideoTranscript) {
  const multi = isMultiVideoTranscript(transcript);
  if (!fence || (!multi && transcript.track.kind === 'visual') || fence.content.length > 12000) return null;
  const lastLine = lines[fence.map![1]! - 1]?.trim().replace(/^(?:>\s*)+/, '');
  if (!lastLine?.startsWith(fence.markup) || lastLine.split(fence.markup[0]!).join('').trim()) return null;
  const code = normalizeLineWrap(fence.content);
  if (!code) return null;
  if (multi) {
    const direct = [...label.matchAll(/\[\[p(\d+)_(c\d+)\]\]/g)].map(match => {
      const ep = transcript.episodes.find(item => item.video.part === Number(match[1]));
      const cue = ep?.cues[Number(match[2]!.slice(1)) - 1];
      return cue?.id === match[2] && cue!.startMs < ep!.video.duration * 1000 ? { ep: ep!, cue: cue! } : null;
    }).filter(Boolean);
    if (direct.length) {
      const found = direct.find(item => matchesOriginal(code, item!.ep, item!.cue));
      return found ? { cueId: `p${found.ep.video.part}_${found.cue.id}` } : null;
    }
    if (!label.includes('&t=')) return null;
    const cited = citedMultiVideoCues(label, transcript);
    const matched = cited.find(item => matchesOriginal(code, item.episode, item.cue));
    return matched ? { cueId: matched.cueId } : null;
  }
  const direct = [...label.matchAll(/\[\[(c\d+)\]\]/g)].map(match => {
    const cue = transcript.cues[Number(match[1]!.slice(1)) - 1];
    return cue?.id === match[1] && cue!.startMs < transcript.video.duration * 1000 ? cue : null;
  }).filter(Boolean);
  // Saved notes carry canonical video time links in place of raw cue IDs.
  if (direct.length) {
    const found = direct.find(cue => matchesOriginal(code, transcript, cue!));
    return found ? { cueId: found.id } : null;
  }
  if (!label.includes('&t=')) return null;
  const seconds = new Set(citedVideoCues(label, transcript.cues, transcript.video).map(item => Math.floor(item.cue.startMs / 1000)));
  const matched = transcript.cues.find(cue => seconds.has(Math.floor(cue.startMs / 1000)) && matchesOriginal(code, transcript, cue!));
  return matched ? { cueId: matched.id } : null;
}

export function verifyVideoCodeSources(content: string, transcript: VideoTranscript) {
  if (!/原文|字幕未核实/.test(content)) return content;
  const lines = content.split('\n');
  const tokens = markdown.parse(content, {});
  const fences = tokens.filter(token => token.type === 'fence');
  const fencesByStart = new Map(fences.map(token => [token.map![0]!, token]));
  const fencesByEnd = new Map(fences.map(token => [token.map![1]! - 1, token]));
  const claimedFences = new Set();
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.map) continue;
    for (let index = token.map![0]!; index < token.map![1]!; index++) {
      const label = lines[index]!;
      const match = originalLabel.exec(label);
      if (!match) {
        if (label.includes(unverifiedLabel) && unverifiedTrailingConnector.test(label)) {
          lines[index] = label.replace(unverifiedTrailingConnector, '$1');
        }
        continue;
      }
      let prev = index - 1;
      while (prev >= 0 && /^(?:[ \t>]|\r)*$/.test(lines[prev]!)) prev--;
      const preceding = fencesByEnd.get(prev);
      let fence: MarkdownToken | null | undefined = preceding && !claimedFences.has(preceding) ? preceding : null;
      if (!fence) {
        let next = index + 1;
        while (next < lines.length && /^(?:[ \t>]|\r)*$/.test(lines[next]!)) next++;
        const following = fencesByStart.get(next);
        if (following && !claimedFences.has(following)) fence = following;
      }
      if (fence) claimedFences.add(fence);
      if (!fence && !label.includes('代码来源')) continue;
      const verified = verifiedFence(fence, label, lines, transcript);
      if (!verified) lines[index] = label.replace(match[1]!, unverifiedLabel).replace(cueSequence, '');
      else if (/\[\[(?:p\d+_)?c\d+\]\]/.test(label)) {
        // The note keeps one time link on this line. It must be the cue that
        // actually matched the block when the model supplied several IDs.
        lines[index] = label.replace(firstCueSequence, `[[${verified.cueId}]]`);
      }
    }
  }
  return lines.join('\n');
}
