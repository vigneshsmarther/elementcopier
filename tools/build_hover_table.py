"""Build the hover lookup table: (widgetType, css property) -> Elementor control.

Reads the static control registry produced by dump_registry.py, keeps only the
controls whose selectors target :hover, expands shared traits onto the widgets
that consume them, and classifies each entry by how unambiguously its selector
maps back to a source DOM node.
"""

import json
import os
import re
from collections import defaultdict

REGISTRY = 'D:/Scarp/elementor-registry/controls.json'
OUT_DIR = 'D:/Scarp/elementor-registry'

# Registry keys that are not widgets: base classes and kit setting tabs.
NOT_WIDGETS = {
    'base', 'posts-base', 'products-base',
    'settings-background', 'settings-layout', 'settings-lightbox',
    'theme-style-buttons', 'theme-style-form-fields',
    'theme-style-images', 'theme-style-typography',
}

# Shared traits -> widgets that use them (verified by grep over the source).
TRAITS = {
    'button-trait': ['button'],
}

# Controls that apply to every widget via the Common stack.
UNIVERSAL = {'common', 'common-base'}

# How a control's stored value is shaped, keyed by control type / group class.
VALUE_SHAPE = {
    'COLOR': 'hex',
    'SLIDER': 'slider',
    'DIMENSIONS': 'dimensions',
    'NUMBER': 'number',
    'SELECT': 'string',
    'CHOOSE': 'string',
    'SWITCHER': 'string',
    'TEXT': 'string',
    'Group_Control_Box_Shadow': 'box_shadow_group',
    'Group_Control_Text_Shadow': 'text_shadow_group',
    'Group_Control_Border': 'border_group',
    'Group_Control_Background': 'background_group',
    'Group_Control_Css_Filter': 'filter_group',
    'Group_Control_Typography': 'typography_group',
    'Group_Control_Text_Stroke': 'text_stroke_group',
}

WRAPPER_ONLY = re.compile(r'^\{\{WRAPPER\}\}:hover$')
# {{WRAPPER}}:hover .elementor-widget-container targets Elementor's own wrapper,
# not a source-DOM element, so it is as unambiguous as {{WRAPPER}}:hover itself.
WRAPPER_SELF = re.compile(
    r'^\{\{WRAPPER\}\}:hover\s*>?\s*\.elementor-widget-container$')
# {{WRAPPER}}:hover .thing   /   {{WRAPPER}} .thing:hover
SIMPLE_DESC = re.compile(
    r'^\{\{WRAPPER\}\}(?::hover)?\s+\.?[\w-]+(?::hover)?$'
)
RISKY = ('::before', '::after', ':not(', '[', '>', '~', '+')


def classify(selector):
    """Return (shape, confidence) for a hover selector template."""
    parts = [p.strip() for p in selector.split(',') if p.strip()]
    if not parts:
        return 'unknown', 'low'

    if all(WRAPPER_ONLY.match(p) or WRAPPER_SELF.match(p) for p in parts):
        return 'wrapper', 'high'

    if any(tok in selector for tok in RISKY):
        return 'complex', 'low'

    if all(SIMPLE_DESC.match(p) for p in parts):
        # A comma list of equivalent simple descendants is still unambiguous.
        return 'descendant', 'medium'

    return 'complex', 'low'


def value_shape(control):
    if control.get('kind') == 'group':
        return VALUE_SHAPE.get(control.get('group'), 'group')
    return VALUE_SHAPE.get(control.get('type'), 'unknown')


def main():
    with open(REGISTRY, encoding='utf-8') as fh:
        reg = json.load(fh)

    # widget -> property -> [entry]
    table = defaultdict(lambda: defaultdict(list))
    stats = defaultdict(int)

    for widget, controls in reg['widgets'].items():
        if widget in NOT_WIDGETS:
            continue

        targets = TRAITS.get(widget, [widget])

        for c in controls:
            for s in c['selectors']:
                if ':hover' not in s['selector']:
                    continue

                shape, conf = classify(s['selector'])
                stats['entries'] += 1
                stats[conf] += 1

                entry = {
                    'control': c['control'],
                    'value_shape': value_shape(c),
                    'selector': s['selector'],
                    'shape': shape,
                    'confidence': conf,
                    'origin': c['origin'],
                    'pro_only': c['origin'] == 'pro',
                    'responsive': c['responsive'],
                }
                if c.get('kind') == 'group':
                    entry['group'] = c.get('group')
                else:
                    entry['type'] = c.get('type')

                for target in targets:
                    for prop in s['properties']:
                        if prop.startswith('--'):
                            stats['css_var_props'] += 1
                        table[target][prop].append(entry)

    # Universal controls (the Common stack) reach every widget at apply time;
    # flag them rather than duplicating across 100 widgets.
    universal = {}
    for key in UNIVERSAL:
        if key in table:
            universal[key] = table.pop(key)

    out = {
        'meta': {
            'elementor_core': reg.get('elementor_core'),
            'elementor_pro': reg.get('elementor_pro'),
            'generated_from': 'controls.json',
            'confidence': {
                'high': 'selector is exactly {{WRAPPER}}:hover — apply automatically',
                'medium': 'single simple descendant — apply when the source rule '
                          'targets one element',
                'low': 'pseudo-element, :not(), or combinator — route to custom_css',
            },
        },
        'universal': universal,
        'widgets': {w: dict(props) for w, props in sorted(table.items())},
    }

    path = os.path.join(OUT_DIR, 'hover-controls.json')
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, indent=1)

    # --- coverage report against the ROX stylesheets -------------------------
    rox = {
        'color': 250, 'background-color': 152, 'transform': 79,
        'border-color': 62, 'opacity': 48, 'filter': 29, 'visibility': 26,
        'box-shadow': 12, 'width': 10, 'text-decoration': 9, 'height': 7,
        'transition': 7,
    }
    print('%-18s %8s %6s %6s %6s' % ('property', 'in ROX', 'high', 'med', 'low'))
    print('-' * 50)
    mappable = 0
    for prop, count in sorted(rox.items(), key=lambda kv: -kv[1]):
        hits = [e for w in table.values() for e in w.get(prop, [])]
        hi = sum(1 for e in hits if e['confidence'] == 'high')
        me = sum(1 for e in hits if e['confidence'] == 'medium')
        lo = sum(1 for e in hits if e['confidence'] == 'low')
        if hi or me:
            mappable += count
        print('%-18s %8d %6d %6d %6d' % (prop, count, hi, me, lo))

    total = sum(rox.values())
    print('-' * 50)
    print('natively mappable: %d / %d declarations (%.0f%%)'
          % (mappable, total, 100.0 * mappable / total))
    print()
    print('table entries: %d  (high %d / medium %d / low %d)'
          % (stats['entries'], stats['high'], stats['medium'], stats['low']))
    print('widgets covered: %d   universal stacks: %s'
          % (len(table), ', '.join(universal) or 'none'))
    print('wrote -> %s' % path)


if __name__ == '__main__':
    main()
