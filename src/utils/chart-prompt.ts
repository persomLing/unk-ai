const chartFields = [
  'line/bar:"labels","series"[{values}]',
  'combo:labels,series[{kind:bar|line,values}],y2Unit?',
  'hbar/donut/gauge/funnel:"items"[{label,value}]',
  'scatter:series[{"points":[{x,y}]}]',
  'radar:indicators[{name,max}],series[{values}]',
  'heatmap:xLabels,yLabels,cells[[列,行,值]]（0起）',
  'sankey:links[{source,target,value}]',
  'treemap:items[{name,value,children?}]',
  'waterfall:items[{label,value,kind?}]',
  'boxplot:items[{label,min,q1,median,q3,max}]',
].join('；');

const chartProtocol = `JSON含type，title/unit可选。\n${chartFields}。`;
const chartSelection = '单年12个月用bar，明细加累计用combo。禁止1行heatmap，跨≥2年或多维矩阵才用。'
  + '增减用waterfall，分位用boxplot，筛选/转化用funnel。短折线保真单调，阶梯"smooth":false。'
  + '避免重复柱图。无真实数据时绝不编造画图。';

export const UNIVERSAL_CHART_GUIDE = '流程时序用```mermaid，概念分步用```svg。'
  + '真实量化数据无需等待用户要求画图，配合表格主动输出```chart，禁SVG统计图。\n'
  + `${chartProtocol}\n${chartSelection}`;

export const FUND_CHART_SELECTION_GUIDE = '量化研报配1–2张 ```fund-chart 或 ```chart，与对比矩阵/表格互补，不能只给纯表格。\n'
  + `${chartProtocol}\n${chartSelection}\n`
  + '收益与风险的同类散点用 scatter，组合穿透用 sankey 或 donut，真实相关性矩阵用 heatmap，市场温度用 gauge。';
