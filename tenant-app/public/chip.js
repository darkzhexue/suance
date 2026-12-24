// Layered isometric chip and PCB illustration.
export function chip() {
  const repeat = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('')
  const line = (d, c = '#569bff', w = 1, o = 0.7) =>
    '<path d="' + d + '" stroke="' + c + '" stroke-width="' + w + '" fill="none" opacity="' + o + '"/>'
  const dot = (x, y, r, c) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>'
  let routes = ''
  for (let s of [-1, 1])
    for (let v of [-1, 1]) {
      for (let i = 0; i < 13; i++) {
        let x = s * (64 + i * 8),
          y = v * (84 - i * 4.4),
          len = 18 + ((i * 17) % 60),
          bend = 12 + (i % 5) * 8,
          end = ((49 * i) % 160) + 44
        let d =
          'M' +
          x +
          ' ' +
          y +
          ' l' +
          len * s +
          ' ' +
          v * len * 0.54 +
          ' h' +
          s * bend +
          ' l' +
          s * end +
          ' ' +
          v * end * 0.54
        routes +=
          line(d, i % 4 ? '#638dff' : '#80faff', i % 3 ? 1 : 2, i % 4 ? 0.48 : 0.9) +
          dot(x + s * (len + bend + end), y + v * (len + end) * 0.54, i % 3 ? 2 : 3, '#76d4ff')
        if (i % 4 === 0) routes += line(d, '#46baff', 4, 0.3)
      }
    }
  const slab = (y, w, h, th, top, edge) =>
    '<g transform="translate(0 ' +
    y +
    ')"><path d="M-' +
    w +
    ' 0 L0 ' +
    h +
    ' ' +
    w +
    ' 0 v' +
    th +
    ' L0 ' +
    (h + th) +
    ' -' +
    w +
    ' ' +
    th +
    'Z" fill="url(#side)" stroke="' +
    edge +
    '" stroke-width="1.3"/><path d="M-' +
    w +
    ' 0 L0 -' +
    h +
    ' ' +
    w +
    ' 0 0 ' +
    h +
    'Z" fill="url(#' +
    top +
    ')" stroke="' +
    edge +
    '" stroke-width="1.8"/></g>'
  const grad = (id, colors) =>
    '<linearGradient id="' +
    id +
    '" x2="1" y2=".3">' +
    colors
      .map((c, i) => '<stop offset="' + i / (colors.length - 1) + '" stop-color="' + c + '"/>')
      .join('') +
    '</linearGradient>'
  return (
    '<svg class="chip" aria-hidden="true" viewBox="-390 -170 700 340" xmlns="http://www.w3.org/2000/svg"><defs>' +
    grad('chip', ['#3142b0', '#388dfa', '#3658eb', '#874bf2']) +
    grad('base', ['#354ec1', '#05194b', '#152e83', '#121944']) +
    grad('side', ['#368aff', '#0a1870', '#3349ce', '#061459', '#2157ef']) +
    grad('die', ['#63c6ff', '#4873ff', '#7a65fb']) +
    '<radialGradient id="sky"><stop stop-color="#6a97ff" stop-opacity=".95"/><stop offset=".58" stop-color="#3753ff" stop-opacity=".54"/><stop offset="1" stop-color="#2d56ff" stop-opacity="0"/></radialGradient><pattern id="mesh" width="32" height="32" patternUnits="userSpaceOnUse" patternTransform="matrix(1 .54 -1 .54 0 0)"><path d="M32 0H0V32" stroke="#b6c9ff" stroke-width=".8" fill="none"/></pattern><filter id="glow" x="-60%" y="-80%" width="220%" height="260%"><feGaussianBlur stdDeviation="5"/></filter></defs>' +
    '<ellipse rx="360" ry="220" fill="url(#sky)"/><rect x="-410" y="-190" width="820" height="380" opacity=".24" fill="url(#mesh)"/>' +
    '<g transform="translate(0 26)">' +
    routes +
    '</g>' +
    repeat(58, (i) =>
      dot(
        ((i * 191) % 640) - 330,
        ((i * 69) % 330) - 161,
        1 + (i % 3) * 0.55,
        i % 4 ? '#8ac7ff' : '#e6fffe',
      ),
    ) +
    slab(37, 156, 84, 10, 'base', '#548aff') +
    slab(30, 150, 81, 7, 'chip', '#81e7ff') +
    slab(17, 148, 80, 11, 'base', '#8cb5ff') +
    repeat(
      2,
      (j) =>
        '<g transform="scale(' +
        (j ? -1 : 1) +
        ' 1)">' +
        repeat(26, (i) =>
          line('M' + (i * 5.2 + 6) + ' ' + (100 - i * 2.81) + 'v16l9 5v4', '#82d8ff', 2, 0.87),
        ) +
        '</g>',
    ) +
    '<g filter="url(#glow)">' +
    slab(4, 133, 72, 10, 'die', '#7bffff') +
    '</g>' +
    slab(-2, 136, 73, 8, 'chip', '#6df4ff') +
    slab(-14, 136, 73, 12, 'base', '#86b6ff') +
    repeat(
      2,
      (j) =>
        '<g transform="scale(' +
        (j ? -1 : 1) +
        ' 1)">' +
        repeat(25, (i) => line('M' + (i * 5 + 7) + ' ' + (56 - i * 2.7) + ' v8', '#6997ff', 2, 0.85)) +
        '</g>',
    ) +
    slab(-34, 112, 60, 16, 'chip', '#b7efff') +
    '<g transform="matrix(.92 .495 -.92 .495 0 -34)"><rect x="-54" y="-54" width="108" height="108" fill="#2335bc" stroke="#c7f6ff"/>' +
    repeat(
      4,
      (j) =>
        '<g transform="rotate(' +
        j * 90 +
        ')">' +
        repeat(15, (i) => line('M' + (i * 6 - 42) + ' -50v-9', '#d4f5ff', 1.8, 1)) +
        '</g>',
    ) +
    '<rect x="-42" y="-42" width="84" height="84" rx="5" fill="url(#die)" stroke="#92faff" stroke-width="2"/><path fill="#fff" d="M-3 -30 Q0 -5 23 -1 Q0 4 -3 28 Q-7 4 -30 -1 Q-7 -5 -3 -30 M19 -31 Q20 -21 31 -19 Q20 -17 19 -7 Q17 -17 7 -19 Q17 -21 19 -31"/></g>' +
    repeat(14, (i) => {
      const x = ((i * 79) % 300) - 144,
        y = ((i * 67) % 74) - 163
      return line('M' + x + ' ' + y + 'v' + (22 + i * 2), '#99ddff', 1.3, 0.65) + dot(x, y, 2, '#b7f3ff')
    }) +
    '</svg>'
  )
}
