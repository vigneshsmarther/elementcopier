"""Static extractor for Elementor widget controls + CSS selector templates.

Parses widget PHP source (core + pro) without a WordPress runtime and emits:
  controls.json           - every control, per widget, with its selector templates
  css-property-index.json - inverted: css property -> [(widget, control, selector)]
  unmapped-report.json    - group-control expansions and parse misses
"""

import json
import os
import re
import sys
from collections import defaultdict

# Group controls expand into several CSS properties under one control name.
# Property lists taken from the group control classes in elementor/includes/controls/groups/.
GROUP_PROPS = {
    'Group_Control_Typography': [
        'font-family', 'font-size', 'font-weight', 'text-transform', 'font-style',
        'text-decoration', 'line-height', 'letter-spacing', 'word-spacing',
    ],
    'Group_Control_Box_Shadow': ['box-shadow'],
    'Group_Control_Text_Shadow': ['text-shadow'],
    'Group_Control_Border': ['border-style', 'border-width', 'border-color'],
    'Group_Control_Background': [
        'background-color', 'background-image', 'background-position',
        'background-repeat', 'background-size', 'background-attachment',
    ],
    'Group_Control_Css_Filter': ['filter'],
    'Group_Control_Text_Stroke': ['-webkit-text-stroke-width', '-webkit-text-stroke-color'],
    'Group_Control_Image_Size': [],  # not a styling group
    'Group_Control_Flex_Item': ['flex-grow', 'flex-shrink', 'align-self', 'order'],
    'Group_Control_Flex_Container': [
        'flex-direction', 'justify-content', 'align-items', 'gap', 'flex-wrap',
    ],
    'Group_Control_Grid_Container': [
        'grid-template-columns', 'grid-template-rows', 'gap', 'justify-items', 'align-items',
    ],
}

CALLS = ('add_control', 'add_responsive_control', 'add_group_control')


def balanced(text, start):
    """Return the substring of a bracketed region beginning at `start` (index of '(')."""
    depth = 0
    i = start
    in_str = None
    while i < len(text):
        ch = text[i]
        if in_str:
            if ch == '\\':
                i += 2
                continue
            if ch == in_str:
                in_str = None
        elif ch in "'\"":
            in_str = ch
        elif ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
            if depth == 0:
                return text[start + 1:i], i
        i += 1
    return None, start


def find_array(block, key):
    """Extract the raw text of an array literal assigned to `key` inside block."""
    m = re.search(r"'%s'\s*=>\s*\[" % re.escape(key), block)
    if not m:
        return None
    start = m.end() - 1
    depth = 0
    i = start
    in_str = None
    while i < len(block):
        ch = block[i]
        if in_str:
            if ch == '\\':
                i += 2
                continue
            if ch == in_str:
                in_str = None
        elif ch in "'\"":
            in_str = ch
        elif ch == '[':
            depth += 1
        elif ch == ']':
            depth -= 1
            if depth == 0:
                return block[start + 1:i]
        i += 1
    return None


PAIR_RE = re.compile(r"'((?:[^'\\]|\\.)*)'\s*=>\s*'((?:[^'\\]|\\.)*)'", re.S)

# Elementor declares reusable selectors as class constants and references them
# as static::NAME / self::NAME. Without resolving these, every control that
# uses one (the whole universal hover stack) is invisible to the scan.
CONST_DECL_RE = re.compile(r"const\s+([A-Z_][A-Z0-9_]*)\s*=\s*'((?:[^'\\]|\\.)*)'")
CONST_PAIR_RE = re.compile(
    r"(?:static|self)::([A-Z_][A-Z0-9_]*)\s*=>\s*'((?:[^'\\]|\\.)*)'", re.S)
CONST_SCALAR_RE = re.compile(
    r"'selector'\s*=>\s*(?:static|self)::([A-Z_][A-Z0-9_]*)")


def file_constants(src):
    return {m.group(1): m.group(2) for m in CONST_DECL_RE.finditer(src)}

SCALAR_RE = re.compile(r"'%s'\s*=>\s*'((?:[^'\\]|\\.)*)'")

# css declarations inside a selector template: "prop: {{VALUE}}; prop2: x;"
DECL_RE = re.compile(r'(?:^|;)\s*(-{0,2}[a-zA-Z][a-zA-Z0-9-]*)\s*:')


def css_props(template):
    props = []
    for m in DECL_RE.finditer(template):
        p = m.group(1)
        if p not in props:
            props.append(p)
    return props


def widget_name(src, path):
    m = re.search(r'function\s+get_name\s*\(\s*\)\s*\{.*?return\s+\'([^\']+)\'', src, re.S)
    if m:
        return m.group(1)
    return os.path.splitext(os.path.basename(path))[0]


def scalar(block, key):
    m = SCALAR_RE.search(block.replace('%s', ''), 0) if False else re.search(
        r"'%s'\s*=>\s*'((?:[^'\\]|\\.)*)'" % re.escape(key), block)
    return m.group(1) if m else None


def parse_file(path, origin):
    with open(path, 'r', encoding='utf-8', errors='replace') as fh:
        src = fh.read()

    wname = widget_name(src, path)
    consts = file_constants(src)
    controls = []
    misses = 0

    for call in CALLS:
        for m in re.finditer(r'\$this->%s\s*\(' % call, src):
            block, _ = balanced(src, m.end() - 1)
            if block is None:
                misses += 1
                continue

            if call == 'add_group_control':
                gm = re.search(r'(Group_Control_[A-Za-z_]+)\s*::\s*get_type', block)
                gtype = gm.group(1) if gm else None
                name = scalar(block, 'name')
                sel = scalar(block, 'selector')
                if not sel:
                    cm = CONST_SCALAR_RE.search(block)
                    if cm:
                        sel = consts.get(cm.group(1))
                props = GROUP_PROPS.get(gtype, [])
                if not props:
                    continue
                controls.append({
                    'widget': wname,
                    'origin': origin,
                    'control': name,
                    'kind': 'group',
                    'group': gtype,
                    'responsive': False,
                    'selectors': [{
                        'selector': sel or '{{WRAPPER}}',
                        'template': '(group)',
                        'properties': props,
                    }],
                })
                continue

            # plain / responsive control: first arg is the control id
            nm = re.match(r"\s*'((?:[^'\\]|\\.)*)'", block)
            if not nm:
                misses += 1
                continue
            name = nm.group(1)

            ctype = None
            tm = re.search(r"'type'\s*=>\s*(?:\\?[A-Za-z_\\]*Controls_Manager::)?([A-Z_]+)", block)
            if tm:
                ctype = tm.group(1)

            sel_arr = find_array(block, 'selectors')
            selectors = []
            if sel_arr:
                for pm in PAIR_RE.finditer(sel_arr):
                    tpl = pm.group(2)
                    selectors.append({
                        'selector': pm.group(1),
                        'template': tpl,
                        'properties': css_props(tpl),
                    })
                # keys written as static::CONST => 'css-property: ...'
                for cm in CONST_PAIR_RE.finditer(sel_arr):
                    resolved = consts.get(cm.group(1))
                    if not resolved:
                        misses += 1
                        continue
                    tpl = cm.group(2)
                    selectors.append({
                        'selector': resolved,
                        'template': tpl,
                        'properties': css_props(tpl),
                    })

            if not selectors:
                continue

            controls.append({
                'widget': wname,
                'origin': origin,
                'control': name,
                'kind': 'responsive' if call == 'add_responsive_control' else 'control',
                'type': ctype,
                'responsive': call == 'add_responsive_control',
                'selectors': selectors,
            })

    return wname, controls, misses


def collect(roots):
    files = []
    for root, origin in roots:
        if not os.path.isdir(root):
            print('  ! missing: %s' % root, file=sys.stderr)
            continue
        for dirpath, _dirs, names in os.walk(root):
            norm = dirpath.replace('\\', '/')
            if '/widgets' not in norm and '/tabs' not in norm and '/elements' not in norm:
                continue
            for n in names:
                if n.endswith('.php'):
                    files.append((os.path.join(dirpath, n), origin))
    return files


def main():
    roots = [
        ('D:/Scarp/elementor/includes/widgets', 'core'),
        ('D:/Scarp/elementor/includes/elements', 'core'),
        ('D:/Scarp/elementor/modules', 'core-module'),
        ('D:/Scarp/elementor/core/kits/documents/tabs', 'kit'),
        ('D:/Scarp/pro-elements/modules', 'pro'),
    ]

    files = collect(roots)
    print('scanning %d php files' % len(files))

    all_controls = []
    per_widget = defaultdict(list)
    total_misses = 0

    for path, origin in files:
        try:
            wname, controls, misses = parse_file(path, origin)
        except Exception as exc:  # keep going; report at the end
            print('  ! %s: %s' % (path, exc), file=sys.stderr)
            total_misses += 1
            continue
        total_misses += misses
        if controls:
            all_controls.extend(controls)
            per_widget[wname].extend(controls)

    # inverted index: css property -> occurrences
    index = defaultdict(list)
    for c in all_controls:
        for s in c['selectors']:
            for prop in s['properties']:
                index[prop].append({
                    'widget': c['widget'],
                    'origin': c['origin'],
                    'control': c['control'],
                    'responsive': c['responsive'],
                    'selector': s['selector'],
                    'template': s['template'],
                })

    out = 'D:/Scarp/elementor-registry'
    os.makedirs(out, exist_ok=True)

    with open(os.path.join(out, 'controls.json'), 'w', encoding='utf-8') as fh:
        json.dump({
            'elementor_core': '4.2.3',
            'elementor_pro': '4.2.2',
            'widget_count': len(per_widget),
            'control_count': len(all_controls),
            'widgets': {k: v for k, v in sorted(per_widget.items())},
        }, fh, indent=1)

    ranked = sorted(index.items(), key=lambda kv: -len(kv[1]))
    with open(os.path.join(out, 'css-property-index.json'), 'w', encoding='utf-8') as fh:
        json.dump({
            'property_count': len(index),
            'properties': {k: v for k, v in ranked},
        }, fh, indent=1)

    # hover-capable selectors are the ones competitors drop
    hover = [c for c in all_controls
             if any(':hover' in s['selector'] for s in c['selectors'])]
    pseudo = [c for c in all_controls
              if any('::before' in s['selector'] or '::after' in s['selector']
                     for s in c['selectors'])]

    summary = {
        'widgets': len(per_widget),
        'styling_controls': len(all_controls),
        'distinct_css_properties': len(index),
        'controls_with_hover_selector': len(hover),
        'controls_with_pseudo_selector': len(pseudo),
        'parse_misses': total_misses,
        'top_properties': [(k, len(v)) for k, v in ranked[:40]],
        'rarest_properties': [(k, len(v)) for k, v in ranked[-40:]],
    }
    with open(os.path.join(out, 'summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, indent=1)

    print(json.dumps({k: v for k, v in summary.items()
                      if k not in ('top_properties', 'rarest_properties')}, indent=1))
    print('\ntop 25 properties:')
    for k, v in ranked[:25]:
        print('  %-28s %d' % (k, len(v)))
    print('\nwrote -> %s' % out)


if __name__ == '__main__':
    main()
