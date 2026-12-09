function DiscordNavIcon({ size = 18 }) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.8',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    h('path', { d: 'M8.5 7.5c2.2-.8 4.8-.8 7 0' }),
    h('path', { d: 'M5.2 16.8C4 13.6 4.3 9.7 6 6.8c2-1.3 4-1.8 6-1.8s4 .5 6 1.8c1.7 2.9 2 6.8.8 10-1.8 1.3-3.8 2.1-5.6 2.4l-1.2-2-1.2 2c-1.8-.3-3.8-1.1-5.6-2.4Z' }),
    h('circle', { cx: '9.2', cy: '12.2', r: '1.3', fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: '14.8', cy: '12.2', r: '1.3', fill: 'currentColor', stroke: 'none' })
  );
}

function PlusIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.1', strokeLinecap: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M12 5v14M5 12h14' })
  );
}

function GearIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('circle', { cx: '12', cy: '12', r: '3.2' }),
    h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z' })
  );
}

function UsersIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }),
    h('circle', { cx: '9', cy: '7', r: '3.5' }),
    h('path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.75' })
  );
}

function EditIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z' })
  );
}

function ReplyIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('polyline', { points: '9 17 4 12 9 7' }),
    h('path', { d: 'M20 18v-2a4 4 0 0 0-4-4H4' })
  );
}

function SendIcon({ size = 15 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('line', { x1: '22', y1: '2', x2: '11', y2: '13' }),
    h('polygon', { points: '22 2 15 22 11 13 2 9 22 2' })
  );
}

function ExitIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M15 18l-6-6 6-6' })
  );
}

function SearchIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('circle', { cx: '11', cy: '11', r: '7' }),
    h('path', { d: 'm20 20-3.5-3.5' })
  );
}

function CopyIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('rect', { x: '9', y: '9', width: '12', height: '12', rx: '2' }),
    h('path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' })
  );
}

function CheckIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('polyline', { points: '20 6 9 17 4 12' })
  );
}

function HashIcon({ size = 18 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.1', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('line', { x1: '4', y1: '9', x2: '20', y2: '9' }),
    h('line', { x1: '4', y1: '15', x2: '20', y2: '15' }),
    h('line', { x1: '10', y1: '3', x2: '8', y2: '21' }),
    h('line', { x1: '16', y1: '3', x2: '14', y2: '21' })
  );
}

function UserPlusIcon({ size = 15 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }),
    h('circle', { cx: '8.5', cy: '7', r: '3.5' }),
    h('line', { x1: '20', y1: '8', x2: '20', y2: '14' }),
    h('line', { x1: '23', y1: '11', x2: '17', y2: '11' })
  );
}

function ChevronIcon({ open, size = 12 }) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '2.2',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      style: { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 120ms ease', flexShrink: 0 },
      'aria-hidden': 'true',
    },
    h('polyline', { points: '9 18 15 12 9 6' })
  );
}

function PersonaAvatar({ persona, size = 34, status = null, isHuman = false }) {
  const color = isHuman ? '#3BA55D' : persona?.avatarColor || '#5865F2';
  const style = isHuman ? 'human' : persona?.avatarStyle || 'bot';
  const label = isHuman ? 'Y' : String(persona?.name || 'A').slice(0, 1).toUpperCase();

  const renderGlyph = () => {
    if (style === 'human') {
      return h(
        Fragment,
        null,
        h('circle', { cx: '20', cy: '15.5', r: '5.5', fill: '#fff' }),
        h('path', { d: 'M9.5 31c1.8-5.5 6.3-8 10.5-8s8.7 2.5 10.5 8', fill: '#fff', fillOpacity: '0.92' })
      );
    }
    if (style === 'cat') {
      return h(
        Fragment,
        null,
        h('path', { d: 'M11 16 L13 9 L18 13 L22 13 L27 9 L29 16 C30 22 26 29 20 29 C14 29 10 22 11 16 Z', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16.5', cy: '19.5', r: '1.8', fill: color }),
        h('circle', { cx: '23.5', cy: '19.5', r: '1.8', fill: color }),
        h('path', { d: 'M18.5 23 L20 24.4 L21.5 23', stroke: color, strokeWidth: '1.6', strokeLinecap: 'round', fill: 'none' })
      );
    }
    if (style === 'fox') {
      return h(
        Fragment,
        null,
        h('polygon', { points: '10,13 15,8 18,15 22,15 25,8 30,13 20,30', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16.5', cy: '19', r: '1.7', fill: color }),
        h('circle', { cx: '23.5', cy: '19', r: '1.7', fill: color }),
        h('circle', { cx: '20', cy: '25.5', r: '1.8', fill: color })
      );
    }
    if (style === 'owl') {
      return h(
        Fragment,
        null,
        h('rect', { x: '11', y: '11', width: '18', height: '19', rx: '9', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16', cy: '19', r: '3.2', fill: color }),
        h('circle', { cx: '24', cy: '19', r: '3.2', fill: color }),
        h('circle', { cx: '16', cy: '19', r: '1.3', fill: '#fff' }),
        h('circle', { cx: '24', cy: '19', r: '1.3', fill: '#fff' }),
        h('polygon', { points: '18.5,23 21.5,23 20,25.8', fill: color })
      );
    }
    if (style === 'orbit') {
      return h(
        Fragment,
        null,
        h('circle', { cx: '20', cy: '20', r: '5.5', fill: '#fff' }),
        h('ellipse', { cx: '20', cy: '20', rx: '13', ry: '5.2', transform: 'rotate(-28 20 20)', stroke: '#fff', strokeWidth: '2.1', fill: 'none', strokeOpacity: '0.9' }),
        h('circle', { cx: '29', cy: '14.5', r: '2.2', fill: '#fff' })
      );
    }
    if (style === 'gem') {
      return h(
        Fragment,
        null,
        h('polygon', { points: '20,8 31,17 20,32 9,17', fill: '#fff', fillOpacity: '0.92' }),
        h('polyline', { points: '9,17 20,20 31,17', stroke: color, strokeWidth: '1.6', fill: 'none' }),
        h('line', { x1: '20', y1: '8', x2: '20', y2: '32', stroke: color, strokeWidth: '1.4', strokeOpacity: '0.7' })
      );
    }
    // default: bot
    return h(
      Fragment,
      null,
      h('line', { x1: '20', y1: '8', x2: '20', y2: '13', stroke: '#fff', strokeWidth: '2.2', strokeLinecap: 'round' }),
      h('circle', { cx: '20', cy: '7.5', r: '2', fill: '#fff' }),
      h('rect', { x: '10', y: '13', width: '20', height: '16', rx: '6', fill: '#fff', fillOpacity: '0.94' }),
      h('circle', { cx: '16', cy: '20.5', r: '2.2', fill: color }),
      h('circle', { cx: '24', cy: '20.5', r: '2.2', fill: color }),
      h('line', { x1: '16.5', y1: '25.3', x2: '23.5', y2: '25.3', stroke: color, strokeWidth: '1.8', strokeLinecap: 'round' })
    );
  };

  return h(
    'span',
    { className: 'dsh-dc-avatar-wrap', style: { width: size, height: size } },
    h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 40 40',
        role: 'img',
        'aria-label': persona?.name || label,
        style: { borderRadius: '50%', display: 'block', flexShrink: 0 },
      },
      h('rect', { width: '40', height: '40', rx: '20', fill: color }),
      renderGlyph()
    ),
    status && h('span', { className: 'dsh-dc-status-dot', 'data-status': status })
  );
}
