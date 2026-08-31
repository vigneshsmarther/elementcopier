/**
 * Capture IR v1 — CSSOM scanner.
 *
 * Walks a selected element subtree in a live page and emits the intermediate
 * representation described in docs/IR-SCHEMA.md.
 *
 * Runs anywhere it has a DOM: an extension content script, or a headless page
 * under test. No dependencies, no build step.
 */

const IR_VERSION = '1.0';

const STATE_PSEUDOS = ['hover', 'focus-visible', 'focus', 'active'];
const TARGET_PSEUDOS = ['::before', '::after', '::marker', '::placeholder'];
// The same pseudo-elements in their older single-colon spelling. Both forms
// mean the same element, so both normalise to the double-colon name.
const LEGACY_PSEUDOS = [':before', ':after', ':marker'];

// Properties that inherit and so must be baked onto the selection root, which
// has been lifted away from the ancestors that supplied them.
const INHERITED = [
	'color', 'font-family', 'font-size', 'font-weight', 'font-style',
	'line-height', 'letter-spacing', 'word-spacing', 'text-align',
	'text-transform', 'text-indent', 'visibility', 'white-space',
	'list-style-type', 'direction',
];

/* ------------------------------------------------------------------ *
 * Shorthand expansion — delegated to the engine.                     *
 * ------------------------------------------------------------------ */

let _scratch = null;

/**
 * Expand any CSS text to longhand by letting the browser do it.
 * Correct by definition, and stays correct as CSS grows.
 *
 * One case the engine cannot expand: a shorthand holding a custom property,
 * such as `border: 1px solid var(--theme-color)`. A var() is substituted at
 * used-value time, long after parsing, so the parser cannot know how many
 * values the shorthand has and leaves every longhand empty. The declaration
 * then survives as a list of property names with no values, and the rule it
 * came from does nothing.
 *
 * Passing the element the rule matched lets those be resolved against it:
 * a custom property is looked up where it is actually inherited, which is the
 * only place its value is defined.
 */
function expandDeclarations(cssText, el) {
	if (!_scratch) _scratch = document.createElement('div');
	_scratch.style.cssText = '';
	_scratch.style.cssText = cssText;

	const out = {};
	const important = [];
	let blank = false;
	for (const prop of _scratch.style) {
		out[prop] = _scratch.style.getPropertyValue(prop);
		if (out[prop] === '') blank = true;
		if (_scratch.style.getPropertyPriority(prop) === 'important') {
			important.push(prop);
		}
	}

	// Retry only for the properties that came back empty, so every other
	// declaration keeps its authored var() and stays themeable.
	if (blank && el && cssText.indexOf('var(') !== -1) {
		_scratch.style.cssText = '';
		_scratch.style.cssText = substituteVars(cssText, el);
		for (const prop of _scratch.style) {
			if (out[prop] === '') out[prop] = _scratch.style.getPropertyValue(prop);
		}
	}

	return { props: out, important };
}

/**
 * Replace every var() in a declaration with the value it resolves to on this
 * element. Nested and defaulted forms — var(--a, var(--b, red)) — resolve from
 * the inside out, so the innermost reference is substituted first.
 */
function substituteVars(cssText, el) {
	const cs = getComputedStyle(el);
	let out = cssText;

	for (let pass = 0; pass < 10; pass++) {
		// Innermost var() only: one with no further var( inside it.
		const next = out.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, (whole, name, fallback) => {
			const value = cs.getPropertyValue(name).trim();
			if (value) return value;
			return fallback === undefined ? whole : fallback.trim();
		});
		if (next === out) break;
		out = next;
	}

	return out;
}

/* ------------------------------------------------------------------ *
 * Selector analysis                                                   *
 * ------------------------------------------------------------------ */

/**
 * Split a selector on top-level combinators, keeping the combinator with the
 * compound that follows it. Bracket- and paren-aware so :not(a > b) survives.
 */
function splitCompounds(selector) {
	const parts = [];
	let buf = '';
	let depth = 0;

	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i];
		if (ch === '(' || ch === '[') depth++;
		else if (ch === ')' || ch === ']') depth--;

		if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
			// collapse runs of whitespace and explicit combinators together
			if (buf.trim()) parts.push(buf.trim());
			buf = '';
			// skip any following combinator/whitespace run
			while (i + 1 < selector.length && ' >+~'.includes(selector[i + 1])) i++;
			continue;
		}
		buf += ch;
	}
	if (buf.trim()) parts.push(buf.trim());
	return parts;
}

/** Remove state pseudo-classes from a compound so it can be matched at rest. */
function stripStates(sel) {
	let out = sel;
	for (const s of STATE_PSEUDOS) {
		out = out.split(':' + s).join('');
	}
	return out || '*';
}

/** Which state pseudo, if any, a compound carries. */
function compoundState(compound) {
	for (const s of STATE_PSEUDOS) {
		if (compound.includes(':' + s)) return s === 'focus-visible' ? 'focus-visible' : s;
	}
	return null;
}

/**
 * Which pseudo-element a selector paints, if any.
 *
 * The single-colon form counts. It is the older spelling of the same thing,
 * and themes still ship it everywhere. Reading only `::before` attributes a
 * `.btn:before` rule to the button itself, so a sweep authored as a separate
 * layer lands on the element as `width: 0` and the effect disappears.
 */
function selectorTarget(selector) {
	for (const t of TARGET_PSEUDOS) {
		if (selector.includes(t)) return t;
	}
	for (const t of LEGACY_PSEUDOS) {
		// `:before` also matches inside `::before`, which the loop above
		// already returned, so reaching here means the legacy spelling.
		if (selector.includes(t)) return ':' + t;
	}
	return 'self';
}

function stripTargets(sel) {
	let out = sel;
	for (const t of TARGET_PSEUDOS) out = out.split(t).join('');
	for (const t of LEGACY_PSEUDOS) out = out.split(t).join('');
	return out || '*';
}

/**
 * Specificity as [ids, classes, elements]. Deliberately approximate: it does
 * not descend into :not()/:is() argument lists. Ties beyond this resolve on
 * source order, which is recorded, so the error is bounded.
 */
function specificity(selector) {
	const sel = selector.replace(/\s+/g, ' ').trim();
	const ids = (sel.match(/#[\w-]+/g) || []).length;
	const classes =
		(sel.match(/\.[\w-]+/g) || []).length +
		(sel.match(/\[[^\]]*\]/g) || []).length +
		(sel.match(/:(?!:)[\w-]+/g) || []).length;
	const elements =
		(sel.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length +
		(sel.match(/::[\w-]+/g) || []).length;
	return [ids, classes, elements];
}

/** Does this parsed media condition hold at the width being captured? */
function mediaApplies(media) {
	if (!media) return true;
	if (media.min_width !== undefined && innerWidth < media.min_width) return false;
	if (media.max_width !== undefined && innerWidth > media.max_width) return false;
	return true;
}

function cmpCascade(a, b) {
	const ai = a.important ? 1 : 0;
	const bi = b.important ? 1 : 0;
	if (ai !== bi) return ai - bi;
	for (let i = 0; i < 3; i++) {
		if (a.specificity[i] !== b.specificity[i]) return a.specificity[i] - b.specificity[i];
	}
	return a.order - b.order;
}

/* ------------------------------------------------------------------ *
 * Stylesheet collection                                               *
 * ------------------------------------------------------------------ */

function parseMediaCondition(text) {
	if (!text) return null;
	const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(text);
	const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(text);
	if (!min && !max) return { raw: text };
	const out = {};
	if (min) out.min_width = parseFloat(min[1]);
	if (max) out.max_width = parseFloat(max[1]);
	return out;
}

/**
 * Flatten every reachable rule into source order, recursing @import in place
 * and @media with the condition attached.
 */
function collectRules() {
	const rules = [];
	const keyframes = {};
	const inaccessible = [];
	let order = 0;

	function walkRuleList(list, media, href) {
		for (const rule of list) {
			// CSSStyleRule
			if (rule.type === 1 || rule instanceof CSSStyleRule) {
				rules.push({
					selectorText: rule.selectorText,
					cssText: rule.style.cssText,
					media,
					href,
					order: order++,
				});
			} else if (rule.type === 4 || (window.CSSMediaRule && rule instanceof CSSMediaRule)) {
				walkRuleList(rule.cssRules, parseMediaCondition(rule.conditionText || rule.media.mediaText), href);
			} else if (rule.type === 3 || (window.CSSImportRule && rule instanceof CSSImportRule)) {
				try {
					walkRuleList(rule.styleSheet.cssRules, media, rule.href);
				} catch (e) {
					inaccessible.push(rule.href);
				}
			} else if (rule.type === 7 || (window.CSSKeyframesRule && rule instanceof CSSKeyframesRule)) {
				keyframes[rule.name] = readKeyframes(rule);
			} else if (rule.cssRules) {
				// @supports, @layer and friends: descend, keep the media context
				walkRuleList(rule.cssRules, media, href);
			}
		}
	}

	for (const sheet of document.styleSheets) {
		let list;
		try {
			list = sheet.cssRules;
		} catch (e) {
			inaccessible.push(sheet.href || '(inline)');
			continue;
		}
		walkRuleList(list, null, sheet.href);
	}

	return { rules, keyframes, inaccessible };
}

function readKeyframes(rule) {
	const stops = [];
	for (const frame of rule.cssRules) {
		const offsets = String(frame.keyText)
			.split(',')
			.map((k) => k.trim())
			.map((k) => (k === 'from' ? 0 : k === 'to' ? 100 : parseFloat(k)));
		const { props } = expandDeclarations(frame.style.cssText);
		for (const offset of offsets) stops.push({ offset, props });
	}
	stops.sort((a, b) => a.offset - b.offset);
	return { stops };
}

/* ------------------------------------------------------------------ *
 * Node classification                                                 *
 * ------------------------------------------------------------------ */

const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'strong', 'em', 'blockquote', 'label', 'li']);

// Inline formatting is part of a text run, not a child box. A heading reading
// "Thinks, Learns, and<br> Scales" is still one heading; treating the <br> as a
// child turns it into a container and loses the text role entirely.
// `i` and `svg` are deliberately excluded — in practice they carry icons, which
// the emitter wants as their own nodes.
const INLINE_TAGS = new Set(['br', 'strong', 'b', 'em', 'span', 'small', 'sup', 'sub', 'u', 'mark', 'abbr', 'wbr', 'code']);

/**
 * Is this inline element part of the text run around it?
 *
 * Usually yes — a `<span>`, a `<strong>` belong to the sentence they sit in.
 * But an inline element wrapping a drawing is a thing in its own right: the
 * icon spans on this kit are `<span class="elementor-icon">` holding an
 * `<svg>`, and each is a teal circle 64px across. Folded into a run they lose
 * the circle, and once their stylesheet stops counting as text they carry no
 * text either and are dropped outright.
 */
function foldsInline(el) {
	if (!INLINE_TAGS.has(el.tagName.toLowerCase())) return false;
	return !el.querySelector('svg, img, picture, video, canvas');
}

function classify(el) {
	const tag = el.tagName.toLowerCase();
	if (tag === 'img' || tag === 'picture' || tag === 'video') return 'media';
	if (tag === 'svg' || tag === 'i') return 'icon';
	if (tag === 'ul' || tag === 'ol') return 'list';
	if (tag === 'a') return hasElementChildren(el) ? 'box' : 'link';
	if (TEXT_TAGS.has(tag) && !hasElementChildren(el)) return 'text';
	return 'box';
}

/** Element children that constitute real structure, ignoring inline formatting. */
function hasElementChildren(el) {
	return Array.from(el.children).some(
		(c) => !isIgnorable(c) && !INLINE_TAGS.has(c.tagName.toLowerCase())
	);
}

/**
 * A slider's own controls: arrows, dots, scrollbars.
 *
 * These belong to the library, not to the design. The target gets its own
 * controls from the carousel it is rebuilt as, so capturing the source's
 * leaves two sets — and the captured ones are laid out as slides, which
 * breaks the track they were meant to drive.
 */
const CHROME_CLASSES = [
	'swiper-button-next', 'swiper-button-prev', 'swiper-pagination', 'swiper-scrollbar',
	'swiper-notification', 'slick-arrow', 'slick-dots', 'slick-sr-only',
	'slider-arrow', 'slider-pagination', 'screen-reader-text', 'sr-only',
];

function isIgnorable(el) {
	const tag = el.tagName.toLowerCase();
	if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return true;

	const cls = typeof el.className === 'string' ? el.className : '';
	return CHROME_CLASSES.some((c) => cls.split(/\s+/).includes(c));
}

/** Swiper / Slick detection — record semantics, never the frozen frame. */
function detectComponent(el) {
	const cls = el.className && typeof el.className === 'string' ? el.className : '';
	const evidence = [];
	if (/\bswiper\b/.test(cls)) evidence.push('class:swiper');
	if (el.querySelector(':scope > .swiper-wrapper')) evidence.push('child:swiper-wrapper');
	if (el.hasAttribute('data-slider-options')) evidence.push('attr:data-slider-options');
	if (/\bslick-slider\b/.test(cls)) evidence.push('class:slick-slider');

	if (evidence.length >= 2) {
		return {
			component: 'carousel',
			detection: { library: /slick/.test(cls) ? 'slick' : 'swiper', confidence: 'high', evidence },
			params: readSliderParams(el),
		};
	}

	return detectAccordion(el);
}

/**
 * An accordion: repeated pairs of a visible header and a hidden panel.
 *
 * Named by shape rather than by class, because the class is whatever the theme
 * called it — `sh-faq-item`, `accordion-item`, `toggle` — while the shape is
 * always the same. The panel being hidden is the part that matters: it is what
 * distinguishes an accordion from a list of headed sections, and it is why a
 * conversion that keeps only the CSS shows every answer at once.
 *
 * The target gets Elementor's own accordion widget, which brings the behaviour
 * with it. Reproducing the toggle in CSS is not possible, and shipping a script
 * with a converted section is not something a page should have to carry.
 */
function detectAccordion(el) {
	const items = Array.from(el.children).filter((child) => child.nodeType === Node.ELEMENT_NODE);
	if (items.length < 2) return null;

	const pairs = [];
	for (const item of items) {
		const parts = Array.from(item.children).filter((c) => c.nodeType === Node.ELEMENT_NODE);
		if (parts.length !== 2) return null;

		const [header, panel] = parts;
		if (!header.textContent.trim()) return null;
		if (!isCollapsed(panel)) return null;
		pairs.push({
			title: headerTitle(header),
			markerAtEnd: markerAtEnd(header),
			markerSpread: /space-between|space-around/.test(getComputedStyle(header).justifyContent),
		});
	}

	return {
		component: 'accordion',
		detection: {
			library: null,
			confidence: 'high',
			evidence: [`${pairs.length} header/panel pairs`, 'every panel is hidden'],
		},
		params: { items: pairs },
	};
}

/**
 * The header's own words, without the open/close marker beside them.
 *
 * A header is usually the question plus an indicator — a "+", a chevron — and
 * Elementor's accordion draws its own, so carrying the source's would show two.
 * The question is whichever child holds the most text; a header with no element
 * children is the question itself.
 */
function headerTitle(header) {
	const clean = (node) => (node.textContent || '').replace(/\s+/g, ' ').trim();
	const parts = Array.from(header.children).filter((c) => c.nodeType === Node.ELEMENT_NODE);

	if (!parts.length) return clean(header);

	const longest = parts.reduce((best, part) => (clean(part).length > clean(best).length ? part : best));
	return clean(longest) || clean(header);
}

/**
 * Does the open/close marker sit after the title rather than before it?
 *
 * Elementor puts its indicator before the title by default; a header that ends
 * with its marker wants the other side. Measured rather than guessed from the
 * markup order, because a flex row can reverse what the source order says.
 */
function markerAtEnd(header) {
	const parts = Array.from(header.children).filter((c) => c.nodeType === Node.ELEMENT_NODE);
	if (parts.length < 2) return false;

	const clean = (n) => (n.textContent || '').replace(/\s+/g, ' ').trim();
	const title = parts.reduce((best, part) => (clean(part).length > clean(best).length ? part : best));
	const marker = parts.find((part) => part !== title && clean(part));
	if (!marker) return false;

	return marker.getBoundingClientRect().left > title.getBoundingClientRect().left;
}

/** Is this element hidden in the way a closed accordion panel is? */
function isCollapsed(el) {
	const cs = getComputedStyle(el);
	if (cs.display === 'none' || cs.visibility === 'hidden') return true;

	// The other common shape: kept in flow at zero height with the overflow cut.
	const height = parseFloat(cs.height) || 0;
	const maxHeight = parseFloat(cs.maxHeight);
	const clipped = /hidden|clip/.test(cs.overflow + cs.overflowY);
	return clipped && (height === 0 || maxHeight === 0);
}

function readSliderParams(el) {
	const raw = el.getAttribute('data-slider-options');
	if (!raw) return {};
	try {
		return JSON.parse(raw);
	} catch (e) {
		return { _unparsed: raw };
	}
}

/**
 * Properties a slider library writes onto its own slides at runtime.
 *
 * Swiper sets an inline height, width, transform and margin on every slide as
 * it lays the track out. Those are inline styles, so the rule scan reports them
 * as authored — but they describe one frame of a running slider, not a design
 * decision. Baked into the output they pin each slide to a fixed height, and a
 * container with `overflow: hidden` then clips whatever does not fit.
 */
const SLIDER_MANAGED = [
	'height', 'width', 'transform', 'transition-duration', 'transition-property',
	'margin-right', 'margin-left', 'block-size', 'inline-size',
];

/** The track and the slides, whose inline styles the library owns. */
function isSliderManagedEl(el) {
	const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
	return /swiper-slide|swiper-wrapper|slick-slide|slick-track/.test(cls);
}

/** Loop-mode duplicates are animation state, not content. */
function isDuplicateSlide(el) {
	const cls = typeof el.className === 'string' ? el.className : '';
	return /swiper-slide-duplicate|slick-cloned/.test(cls);
}

/* ------------------------------------------------------------------ *
 * Capture                                                             *
 * ------------------------------------------------------------------ */

export function capture(rootEl, options = {}) {
	const { rules, keyframes, inaccessible } = collectRules();

	const assets = {};
	const animations = {};
	let nodeSeq = 0;
	let assetSeq = 0;

	// element -> node id, so a hover trigger can name the ancestor that fires it
	const idOf = new Map();

	function nextNodeId() {
		return 'n_' + String(++nodeSeq).padStart(3, '0');
	}

	function addAsset(entry) {
		const id = 'img_' + String(++assetSeq).padStart(2, '0');
		assets[id] = entry;
		return id;
	}

	/* ---- pass 1: build the tree and assign ids ---------------------- */

	/**
	 * The text a reader actually sees inside an element.
	 *
	 * `textContent` includes what is inside `<style>` and `<script>`, which are
	 * not text at all. An inline `<svg>` icon carries its own stylesheet, and
	 * merged into the run beside it that stylesheet was rendered as a paragraph:
	 * four icons on a page came out reading `.st0{fill:#FFFFFF;}`.
	 */
	function visibleText(el) {
		let out = '';
		const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
			acceptNode(textNode) {
				for (let p = textNode.parentNode; p && p !== el.parentNode; p = p.parentNode) {
					const tag = p.tagName && p.tagName.toLowerCase();
					if (tag === 'style' || tag === 'script') return NodeFilter.FILTER_REJECT;
				}
				return NodeFilter.FILTER_ACCEPT;
			},
		});
		while (walk.nextNode()) out += walk.currentNode.textContent;
		return out;
	}

	function buildTree(el, isRoot, insideSlider = false) {
		if (isIgnorable(el) || isDuplicateSlide(el)) return null;
		// Inline formatting stays inside its parent's text run rather than
		// becoming a node of its own.
		if (!isRoot && foldsInline(el)) return null;

		const node = {
			id: nextNodeId(),
			tag: el.tagName.toLowerCase(),
			role: classify(el),
			component: null,
			content: null,
			asset: null,
			geometry: null,
			layers: [],
			children: [],
		};
		idOf.set(el, node.id);

		// Only the track and the slides themselves are laid out by the library.
		// Everything else inside a carousel is ordinary design, and stripping
		// its width or transform removes the card widths and the hover zoom.
		if (insideSlider && isSliderManagedEl(el)) node._insideSlider = true;

		const comp = detectComponent(el);
		if (comp) {
			node.role = 'component';
			node.component = comp.component;
			node.detection = comp.detection;
			node.params = comp.params;
		}

		node._el = el;
		node._isRoot = !!isRoot;

		// An SVG is a leaf. Its insides are drawing instructions, not content:
		// walking into them turns a `<style>` block into a paragraph, and four
		// icons on this page rendered the literal text `.st0{fill:#FFFFFF;}`
		// where their artwork should have been. The whole element travels as
		// markup instead.
		if (node.role === 'icon' && el.tagName.toLowerCase() === 'svg') return node;

		// An element carrying both text and child elements becomes a container,
		// and a container cannot render text — the label of a "Read More" link
		// sitting beside its arrow icon would simply vanish. Split that text
		// into a node of its own so it survives as a widget.
		const splitText = node.role !== 'text' && node.role !== 'link';

		for (const child of el.childNodes) {
			if (child.nodeType === Node.TEXT_NODE) {
				if (!splitText) continue;
				const text = child.textContent.replace(/\s+/g, ' ').trim();
				if (text) node.children.push(textNode(text, el));
				continue;
			}
			if (child.nodeType !== Node.ELEMENT_NODE) continue;

			// Inline formatting never becomes a node of its own — a <span>, a
			// <strong>, a <br> are part of the run around them. When that run
			// is split out they have to travel with it, or their text is lost
			// outright: the "+" in `<div>Question</div><span>+</span>` simply
			// disappears, and a list written as "item<br>item" comes back as
			// one paragraph with every line after the first moved up.
			if (splitText && foldsInline(child)) {
				// An inline element with no text carries nothing to merge. A
				// library's live-region announcer is exactly that, and folding
				// it in gives its parent an extra child — enough to stop a
				// carousel binding to the track it was meant to drive.
				const tag = child.tagName.toLowerCase();
				if (tag !== 'br' && !visibleText(child).trim()) continue;

				const markup = inlineMarkupOf(child);
				const previous = node.children[node.children.length - 1];

				if (previous && previous.content && typeof previous.content.html === 'string') {
					previous.content.html += markup;
					previous.content.text += visibleText(child).replace(/\s+/g, ' ');
				} else {
					const text = visibleText(child).replace(/\s+/g, ' ').trim();
					const run = textNode(text, el);
					run.content.html = markup;
					node.children.push(run);
				}
				continue;
			}

			const c = buildTree(child, false, insideSlider || !!comp);
			if (c) node.children.push(c);
		}
		return node;
	}

	/**
	 * A node standing in for a run of text that had nowhere else to live.
	 *
	 * It carries no styling of its own: the text was inheriting from the
	 * element it was lifted out of, and that element keeps its own rules, so
	 * inheritance still reaches it.
	 */
	// Text properties an inline element can carry that its parent does not. The
	// element's classes mean nothing on the target site, so anything they set
	// has to travel with the markup or it is lost — a `<span>` that makes a
	// heading's inner line smaller comes out at the heading's own size.
	const INLINE_CARRY = [
		'font-size', 'font-weight', 'font-style', 'color', 'line-height',
		'letter-spacing', 'text-transform', 'text-decoration-line', 'display',
		'margin-bottom', 'margin-top',
	];

	/** Write on `target` whatever `el` styles differently from its parent. */
	function carryInto(el, target) {
		if (!el.parentElement) return;
		// A line break has nothing to style, and it differs from any block
		// parent on `display` alone, which would decorate every one of them.
		if (el.tagName.toLowerCase() === 'br') return;

		const own = getComputedStyle(el);
		const parent = getComputedStyle(el.parentElement);

		const carried = [];
		for (const prop of INLINE_CARRY) {
			const value = own.getPropertyValue(prop);
			if (!value) continue;
			// `display` is the one property the parent cannot be compared
			// against: a `<span>` set to `display: block` inside a block parent
			// matches it exactly, and is skipped — so the span rejoins the
			// heading's line box and takes the heading's line-height with it,
			// which grew a two-line title from 78px to 94px. What matters is
			// that it differs from what a span is by default.
			if (prop === 'display') {
				if (value === 'inline') continue;
			} else if (value === parent.getPropertyValue(prop)) {
				continue;
			}
			// A block box that is its parent's only child has both its vertical
			// margins adjoining the parent's, and adjoining margins collapse:
			// in the source they occupy no space at all. Carried across they
			// would, and the heading grows by exactly the margin.
			if (prop === 'margin-top' || prop === 'margin-bottom') {
				if (own.display === 'block' && el.parentElement.childElementCount === 1
					&& !el.parentElement.textContent.replace(el.textContent, '').trim()) continue;
			}
			carried.push(`${prop}: ${value}`);
		}
		if (!carried.length) return;

		const existing = target.getAttribute('style');
		target.setAttribute('style', (existing ? existing.replace(/;?$/, '; ') : '') + carried.join('; '));
	}

	/**
	 * The element's markup, with whatever its classes styled written inline.
	 */
	function inlineMarkupOf(child) {
		const clone = child.cloneNode(true);
		carryInto(child, clone);
		carryDescendants(child, clone);
		return clone.outerHTML;
	}

	/** The same, for every element inside a text run's markup. */
	function styledInnerHtml(el) {
		const clone = el.cloneNode(true);
		carryDescendants(el, clone);
		return clone.innerHTML.trim();
	}

	function carryDescendants(el, clone) {
		const source = el.querySelectorAll('*');
		const copy = clone.querySelectorAll('*');
		for (let i = 0; i < source.length && i < copy.length; i++) {
			carryInto(source[i], copy[i]);
		}
	}

	function textNode(text, parentEl) {
		const href = parentEl.tagName.toLowerCase() === 'a' ? parentEl.getAttribute('href') : null;

		return {
			id: nextNodeId(),
			tag: '#text',
			role: href ? 'link' : 'text',
			component: null,
			content: href
				? { text, html: text, href, target: parentEl.getAttribute('target') }
				: { text, html: text },
			asset: null,
			geometry: null,
			layers: [],
			children: [],
			_el: parentEl,
			_synthetic: true,
			_isRoot: false,
		};
	}

	const root = buildTree(rootEl, true);
	if (!root) throw new Error('capture: selection produced no capturable node');

	/* ---- pass 2: styles, content, assets ---------------------------- */

	/**
	 * Which properties an author actually set on this element.
	 *
	 * A computed style is ~540 properties, nearly all UA defaults or inherited
	 * values; emitting them all would bury the dozen that matter. The answer
	 * comes from the rules that match, not from the computed style:
	 *
	 *  - Diffing against a probe element fails, because a rule like
	 *    `.card h3 {...}` matches the probe as well and cancels itself out.
	 *  - Diffing against UA defaults fails for layout properties, because
	 *    computed style reports *used* values — `height` reads `386px` whether
	 *    or not anyone wrote it.
	 *
	 * Scanning matched rules has neither problem, costs no reflow, and yields
	 * exactly the declarations someone wrote.
	 */
	function authoredProps(el, target = 'self') {
		const names = new Set();
		// The cascade-winning declaration for the few properties whose computed
		// value is a used value, kept so the authored form can replace it.
		const written = new Map();

		for (const rule of rules) {
			// A rule inside a media block is part of the cascade whenever its
			// condition holds. Skipping every one of them loses the properties
			// a layout depends on — a column written as `min-width: 768px` and
			// nothing else — because the capture runs at a width where the rule
			// applies and nothing else declares it.
			if (rule.media && !mediaApplies(rule.media)) continue;
			for (const oneSelector of rule.selectorText.split(',')) {
				const sel = oneSelector.trim();
				if (!sel || STATE_PSEUDOS.some((s) => sel.includes(':' + s))) continue;
				if (selectorTarget(sel) !== target) continue;

				let hit = false;
				try {
					hit = el.matches(stripTargets(sel));
				} catch (e) {
					continue;
				}
				if (!hit) continue;

				const { props } = expandDeclarations(rule.cssText, el);
				const rank = { important: false, specificity: specificity(sel), order: rule.order };

				for (const prop of Object.keys(props)) {
					names.add(prop);
					if (!AUTHORED_VALUE_PROPS.includes(prop)) continue;
					// `auto` says nothing about size — it defers to something
					// else. There the used value is the informative one, and
					// taking the authored word instead loses the height an
					// image was actually drawn at. On a margin it is the
					// opposite: `auto` is the whole instruction, and the used
					// value is one width's worth of leftover space.
					if (!prop.startsWith('margin')
						&& /^(auto|initial|inherit|unset)$/.test(String(props[prop]).trim())) continue;
					const held = written.get(prop);
					if (!held || cmpCascade(held.rank, rank) <= 0) {
						written.set(prop, { value: props[prop], rank });
					}
				}
			}
		}

		// Inline style outranks every selector.
		const inline = el.getAttribute('style');
		if (inline) {
			const { props } = expandDeclarations(inline, el);
			for (const prop of Object.keys(props)) {
				names.add(prop);
				if (AUTHORED_VALUE_PROPS.includes(prop)) {
					written.set(prop, { value: props[prop], rank: { important: true, specificity: [9, 9, 9], order: 1e9 } });
				}
			}
		}

		return { names: [...names], written };
	}

	/** Every track a raw pixel length: a used value wearing an author's clothes. */
	function isMeasuredTrackList(value) {
		const tracks = String(value || '').trim().split(/\s+/);
		return tracks.length > 0 && tracks.every((t) => /^[\d.]+px$/.test(t));
	}

	function positioned(el) {
		const pos = getComputedStyle(el).position;
		return pos === 'absolute' || pos === 'fixed';
	}

	/**
	 * Does a percentage size still describe what the box was drawn at?
	 *
	 * For an out-of-flow box `offsetParent` is the ancestor it is measured
	 * against, so the answer can simply be worked out rather than assumed.
	 */
	function percentageHolds(el, prop, value) {
		const text = String(value).trim();
		if (!text.endsWith('%')) return true;

		// An image is its own answer. If it was drawn at its natural
		// proportions then `height: 100%` resolved to `auto` — the ancestor it
		// named had no definite height of its own — and forcing the percentage
		// to work stretches a photo the source never stretched.
		if (prop === 'height' && el.tagName.toLowerCase() === 'img' && el.naturalWidth) {
			const box = el.getBoundingClientRect();
			const natural = (box.width * el.naturalHeight) / el.naturalWidth;
			if (Math.abs(natural - box.height) <= 1) return false;
		}

		const holder = el.offsetParent;
		if (!holder) return true;
		const against = prop === 'width' ? holder.clientWidth : holder.clientHeight;
		const drawn = prop === 'width' ? el.getBoundingClientRect().width : el.getBoundingClientRect().height;
		return Math.abs((parseFloat(text) / 100) * against - drawn) <= 1;
	}

	function baseLayer(el, isRoot, sliderManaged = false) {
		// Properties recorded for the root that no stylesheet rule declared, so
		// the rule scan below cannot discover them.
		const rootExtras = [];
		const cs = getComputedStyle(el);
		const props = {};
		for (const prop of cs) props[prop] = cs.getPropertyValue(prop);

		if (isRoot) {
			// The selection has been lifted away from its ancestors; inherited
			// values must travel with it or the section silently reflows.
			for (const prop of INHERITED) {
				props[prop] = cs.getPropertyValue(prop);
			}

			// Width is usually imposed by an ancestor the selection no longer
			// has — a layout container with a max-width. Without recording the
			// width it was actually rendered at, the section stretches to fill
			// whatever it is pasted into and every child shifts with it.
			// A negative margin positions the element against a sibling that the
			// selection no longer has. Kept, it drags the section into whatever
			// sits above it once pasted.
			for (const side of ['top', 'right', 'bottom', 'left']) {
				const key = 'margin-' + side;
				if (parseFloat(props[key]) < 0) props[key] = '0px';
			}

			const measured = Math.round(el.getBoundingClientRect().width);
			if (measured > 0) {
				// A section that already fills the viewport was never held to a
				// width — the ancestor was fluid. Recording the pixels it
				// happened to occupy pins it there, and on a narrower screen
				// than the one it was measured on it then overflows.
				const fluid = measured >= innerWidth - 2;
				props['max-width'] = fluid ? '100%' : measured + 'px';
				rootExtras.push('max-width');

				// A layout container also centred the section. Detecting that
				// from the immediate parent fails, because the parent is the
				// container itself and shares the same width — the slack sits
				// further up the tree. A section pinned to a fixed width is
				// centred in practice, so centre it.
				props['margin-left'] = 'auto';
				props['margin-right'] = 'auto';
				rootExtras.push('margin-left', 'margin-right');
			}
		}

		const { names, written } = authoredProps(el);

		// Put the authored form back where the computed value was a used value.
		//
		// Not on the root's own synthesised size: that stands in for the layout
		// container the selection was lifted out of, and a rule from the page
		// would describe a width the section no longer sits in.
		//
		// And not for an image's own size. A percentage height resolves against
		// an ancestor with a definite height, and after conversion the image
		// sits in a widget wrapper that has none — so `height: 100%` silently
		// becomes `auto` and the image reverts to its natural proportions. The
		// height it was drawn at is the thing worth keeping.
		// A percentage is the exception to that exception. Pinned to the pixels
		// it happened to measure at, an image that fills its section is right at
		// one width and wrong at every other — at 768 it stayed 325px tall in a
		// 353px section and the photo came out cropped. The percentage is kept,
		// and the emitter gives the wrapper chain a height for it to resolve
		// against.
		const isImage = el.tagName.toLowerCase() === 'img';
		for (const [prop, entry] of written) {
			if (!entry.value) continue;
			if (rootExtras.includes(prop)) continue;
			if (isImage && (prop === 'width' || prop === 'height')
				&& (!String(entry.value).trim().endsWith('%')
					|| !percentageHolds(el, prop, entry.value))) continue;
			// A percentage on an out-of-flow box is measured against whichever
			// ancestor positions it, and that ancestor need not survive the
			// conversion — Elementor rebuilds the tree and positions containers
			// of its own. Where it already disagrees with what the box was
			// actually drawn at, the percentage is describing a parent that is
			// about to change, and the measurement is the safer record: a
			// decorative shape 284px across was written `width: 100%` and came
			// out 1140 wide, painted over the cards beside it.
			if (positioned(el) && (prop === 'width' || prop === 'height')
				&& !percentageHolds(el, prop, entry.value)) continue;
			// On a margin only one authored word is worth more than the
			// measurement, and that is `auto`. Anything else the source wrote
			// may be a `calc()` of variables nothing downstream can measure —
			// Bootstrap's gutter is `calc(var(--bs-gutter-x)/ -2)` — and taking
			// it literally lost the -12px pull-back that makes the row line up.
			if (prop.startsWith('margin') && String(entry.value).trim() !== 'auto') continue;
			props[prop] = entry.value;
		}

		// A grid template of bare pixel tracks is what the browser worked out,
		// never what anyone wrote: an author writes `1fr`, `auto`, `minmax()`
		// or a `repeat()`. Recorded as authored it pins every row to the height
		// the text happened to need at the width it was measured at, and a
		// phone one size larger clips its cards.
		// An out-of-flow box shrinks to fit its content, so nothing states its
		// size and only the measurement knows it. Elementor then gives it
		// `width: 100%` and a decorative shape 284px across spread over the
		// whole 1140px section and painted across the cards.
		const outOfFlow = /absolute|fixed/.test(String(props.position || ''));

		// And a size in pixels that no rule ever wrote is the same thing: the
		// box the element happened to occupy at the width it was read at. A
		// heading recorded as `width: 351px` on a 375px phone keeps that width
		// on a 414px one and wraps its text a word early. Only sizes a rule
		// actually states are kept — except an image's, where the measurement
		// is the only thing that knows the size.
		const SIZES = /^(width|height|max-width|min-width|flex-basis)$/;
		const stated = names.filter((p) => {
			if (/^grid-template-(rows|columns)$/.test(p) && isMeasuredTrackList(props[p])) return false;
			if (!isImage && !outOfFlow && SIZES.test(p) && /px$/.test(String(props[p]).trim()) && !written.has(p)) return false;
			return true;
		});

		return {
			state: 'base',
			trigger: null,
			target: 'self',
			media: null,
			props,
			// A few longhands (background-position-x/y) are enumerable on
			// el.style but not on computed style; keep only names with a value.
			authored: [...stated, ...rootExtras]
				.filter((p) => p in props)
				.filter((p) => !(sliderManaged && SLIDER_MANAGED.includes(p))),
			important: [],
			origin: { selector: '(computed)', specificity: [0, 0, 0], sheet: null, order: -1 },
		};
	}


	/**
	 * Conditional layers: states and breakpoints, which computed style cannot
	 * reach. Only the declarations the rule actually authored are recorded, so
	 * "changes on hover" stays distinguishable from "happens to be this value".
	 */
	function conditionalLayers(el) {
		const found = [];

		for (const rule of rules) {
			for (const oneSelector of rule.selectorText.split(',')) {
				const sel = oneSelector.trim();
				if (!sel) continue;

				const target = selectorTarget(sel);
				const compounds = splitCompounds(stripTargets(sel));
				if (!compounds.length) continue;

				// which compound, if any, carries the state pseudo
				let stateIndex = -1;
				let state = null;
				for (let i = 0; i < compounds.length; i++) {
					const s = compoundState(compounds[i]);
					if (s) {
						stateIndex = i;
						state = s;
						break;
					}
				}

				// A breakpoint's own values are measured by rendering at that
				// width, not read out of `@media` rules: a rule inside a media
				// block still loses to a plainer rule with higher specificity,
				// so the rules alone give values the page never shows. What is
				// left here is what measuring cannot reach — a hover, or a
				// pseudo-element, at a particular width.
				if (!state && target === 'self') continue;

				const restSelector = compounds.map(stripStates).join(' ');
				let matches = false;
				try {
					matches = el.matches(restSelector);
				} catch (e) {
					continue; // selector we cannot evaluate (::part, :has in old engines)
				}
				if (!matches) continue;

				// Resolve the trigger: the element whose state activates this rule.
				let trigger = null;
				if (state) {
					if (stateIndex === compounds.length - 1) {
						trigger = 'self';
					} else {
						const prefix = compounds.slice(0, stateIndex + 1).map(stripStates).join(' ');
						const ancestor = closestMatching(el, prefix);
						trigger = ancestor ? idOf.get(ancestor) || null : null;
						// A trigger outside the selection cannot be reproduced.
						if (!trigger) continue;
					}
				}

				const { props, important } = expandDeclarations(rule.cssText, el);
				if (!Object.keys(props).length) continue;

				found.push({
					state: state || 'base',
					trigger,
					target,
					media: rule.media,
					props,
					important,
					origin: {
						selector: sel,
						specificity: specificity(sel),
						sheet: rule.href,
						order: rule.order,
						shorthand: rule.cssText,
					},
				});
			}
		}

		return mergeLayers(found);
	}

	/** Walk up from el to find the nearest ancestor-or-self matching `sel`. */
	function closestMatching(el, sel) {
		try {
			return el.closest(sel);
		} catch (e) {
			return null;
		}
	}

	/**
	 * Layers sharing (state, trigger, target, media) collapse into one, applied
	 * in cascade order so the winning declaration lands last.
	 */
	function mergeLayers(layers) {
		const buckets = new Map();

		for (const layer of layers) {
			const key = [
				layer.state,
				layer.trigger || '-',
				layer.target,
				layer.media ? JSON.stringify(layer.media) : '-',
			].join('|');

			if (!buckets.has(key)) buckets.set(key, []);
			buckets.get(key).push(layer);
		}

		const out = [];
		for (const [, group] of buckets) {
			group.sort((a, b) =>
				cmpCascade(
					{ important: a.important.length > 0, specificity: a.origin.specificity, order: a.origin.order },
					{ important: b.important.length > 0, specificity: b.origin.specificity, order: b.origin.order }
				)
			);

			const merged = {
				state: group[0].state,
				trigger: group[0].trigger,
				target: group[0].target,
				media: group[0].media,
				props: {},
				important: [],
				origin: group[group.length - 1].origin,
				sources: group.map((g) => g.origin.selector),
			};
			for (const layer of group) {
				Object.assign(merged.props, layer.props);
				for (const p of layer.important) {
					if (!merged.important.includes(p)) merged.important.push(p);
				}
			}
			out.push(merged);
		}
		return out;
	}

	// Typography an Elementor widget replaces with its own defaults. A source
	// element inherits these and declares none of them, so they are lost unless
	// the rendered value is recorded.
	// `line-height` and `letter-spacing` belong here as much as size does, and
	// for the same reason: a paragraph almost never states its own leading — it
	// inherits it from the stylesheet's base rule and declares nothing. An
	// Elementor widget then supplies its own, and three lines of body text that
	// stood 26px apart come out at 18 and look cramped everywhere on the page.
	const TEXT_INHERITED = ['font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing'];

	// Properties whose computed value is a *used* value: the browser reports
	// the pixels it resolved to, not what was written. A grid authored as
	// `repeat(2, 1fr)` reads back as `499.5px 499.5px`, which pins the layout
	// to the width it happened to be captured at. The authored form has to come
	// from the rule that set it.
	const AUTHORED_VALUE_PROPS = [
		'grid-template-columns', 'grid-template-rows', 'grid-template-areas',
		// Sizes are the classic case: a column written as `width: 50%` reads
		// back as the pixels it resolved to, which pins it to the width it was
		// captured at and stops it being a half-column at any other.
		'width', 'height', 'max-width', 'min-width', 'flex-basis',
		// And margins, for a subtler version of the same thing. `margin: 0 auto`
		// reports the space it happened to take — 130px either side of a row at
		// 1280 — and written down as a real margin those 130px stay on a 375px
		// screen, leaving 75px for two cards. The word `auto` is what centres
		// the box at every width; the pixels only describe one of them.
		// Only the horizontal ones. A vertical `auto` margin is rare in a
		// source and ruinous in an Elementor container, which is a flex column:
		// there it eats the free space and pushed a paragraph 400px below its
		// heading. Sideways is where the centring lives.
		'margin-left', 'margin-right',
		'margin-inline-start', 'margin-inline-end',
	];

	/**
	 * Record a rendered value as if the source had declared it.
	 *
	 * `authored` lists what someone wrote, which is the right basis for almost
	 * everything. It is the wrong basis where the target replaces an inherited
	 * value with a default of its own: there the value has to be carried even
	 * though no rule states it.
	 */
	function materialise(node, props) {
		const base = node.layers.find((l) => l.state === 'base' && l.target === 'self');
		if (!base) return;

		for (const prop of props) {
			if (base.props[prop] && !base.authored.includes(prop)) base.authored.push(prop);
		}
	}

	function fillNode(node) {
		const el = node._el;

		// A synthetic text node has no element of its own. Scanning rules for
		// it would copy the parent's styling onto the text a second time, so it
		// gets a bare layer and inherits, which is what it did in the source.
		if (node._synthetic) {
			node.geometry = null;

			// The text run was inheriting its appearance from the element it sat
			// in. Lifting it into a widget replaces that inheritance with the
			// widget's own defaults — a heading arrives at the theme's heading
			// size and colour — so what it was inheriting has to be recorded
			// explicitly or the text changes size, weight and colour.
			const cs = getComputedStyle(el);
			const props = {};
			for (const prop of INHERITED) props[prop] = cs.getPropertyValue(prop);

			node.layers.push({
				state: 'base',
				trigger: null,
				target: 'self',
				media: null,
				props,
				authored: INHERITED.slice(),
				important: [],
				origin: { selector: '(text run)', specificity: [0, 0, 0], sheet: null, order: -1 },
			});
			return;
		}

		const rect = el.getBoundingClientRect();
		node.geometry = {
			x: Math.round(rect.x),
			y: Math.round(rect.y),
			w: Math.round(rect.width),
			h: Math.round(rect.height),
		};

		node.layers.push(baseLayer(el, node._isRoot, !!node._insideSlider));
		// Pseudo-elements come from the rule scan in conditionalLayers, not from
		// getComputedStyle(el, '::after'): computed style reports *used* values,
		// so a sweep authored as `width: 100%` comes back as `width: 312px` and
		// stops being responsive. The rule scan preserves what was written.
		node.layers.push(...conditionalLayers(el));

		// content + assets
		if (node.role === 'media' && el.tagName.toLowerCase() === 'img') {
			node.asset = addAsset({
				type: 'image',
				src: el.currentSrc || el.src,
				srcset: el.getAttribute('srcset') || null,
				natural: { w: el.naturalWidth, h: el.naturalHeight },
				local_id: null,
			});
			node.content = { alt: el.getAttribute('alt') || '', asset: node.asset };
		} else if (node.role === 'text') {
			// The markup keeps its classes, which mean nothing on the target
			// site, so anything they styled has to travel with it: a <span>
			// setting a smaller size inside a heading is otherwise rendered at
			// the heading's own size.
			node.content = { text: el.textContent.trim(), html: styledInnerHtml(el) };

			// Body text usually declares nothing about its own size or weight:
			// it inherits both, often from the stylesheet's base rule. An
			// Elementor text widget brings its own defaults instead, so a
			// paragraph that read 16px and regular comes out large and bold.
			// What it actually rendered at has to be recorded to survive.
			materialise(node, TEXT_INHERITED);
		} else if (node.role === 'link') {
			node.content = {
				href: el.getAttribute('href'),
				target: el.getAttribute('target'),
				text: el.textContent.trim(),
			};
			materialise(node, TEXT_INHERITED);
		} else if (node.role === 'icon') {
			// An icon font takes its size from the inherited font-size, which no
			// rule declares. Elementor's icon widget has its own default size,
			// so the rendered size must be recorded or the icon changes size.
			materialise(node, ['font-size']);

			// SVG elements expose className as an SVGAnimatedString, not a string.
			const raw = el.getAttribute('class') || '';
			node.content = {
				classes: raw.split(/\s+/).filter(Boolean),
				svg: el.tagName.toLowerCase() === 'svg' ? el.outerHTML : null,
			};
		} else if (node.role === 'list') {
			node.content = {
				ordered: el.tagName.toLowerCase() === 'ol',
				items: Array.from(el.children).map((li) => li.textContent.trim()),
			};
		}

		// background images are assets too
		for (const layer of node.layers) {
			const bg = layer.props['background-image'];
			if (bg && bg !== 'none') {
				const m = /url\(["']?(.*?)["']?\)/.exec(bg);
				if (m) {
					addAsset({ type: 'image', src: m[1], srcset: null, natural: null, local_id: null });
				}
			}
			const anim = layer.props['animation-name'];
			if (anim && anim !== 'none' && keyframes[anim]) animations[anim] = keyframes[anim];
		}

		for (const child of node.children) fillNode(child);
	}

	fillNode(root);

	/* ---- pass 3: strip working fields ------------------------------- */

	function clean(node) {
		delete node._el;
		delete node._isRoot;
		delete node._synthetic;
		delete node._insideSlider;
		node.children.forEach(clean);
		return node;
	}
	clean(root);

	return {
		ir_version: IR_VERSION,
		meta: {
			source_url: location.href,
			captured_at: new Date().toISOString(),
			viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
			selection: options.selection || describeSelector(rootEl),
			user_agent: navigator.userAgent,
			inaccessible_sheets: inaccessible,
			rules_scanned: rules.length,
			// Which families this page actually loads as web fonts. A page can
			// name a font it never loads — `font-family: Roboto, sans-serif`
			// with no Roboto anywhere — and then renders in whatever the
			// visitor happens to have. A target site that does load that font
			// renders the same declaration differently, and the difference
			// looks like a conversion fault until this is known.
			webfonts: [...new Set(Array.from(document.fonts, (f) => f.family))],
		},
		tokens: readTokens(),
		initials: readInitials(),
		assets,
		animations,
		root,
	};
}

function describeSelector(el) {
	const tag = el.tagName.toLowerCase();
	const cls = typeof el.className === 'string' && el.className.trim()
		? '.' + el.className.trim().split(/\s+/).join('.')
		: '';
	return tag + cls;
}

/**
 * The CSS initial value of every property, read from the engine.
 *
 * Expanding a shorthand yields every longhand it covers, so `background: #fff`
 * produces background-repeat, -attachment, -origin and -clip at their initial
 * values. Those are expansion residue, not authorial intent, and comparing
 * against this map is how the emitter tells the difference.
 */
function readInitials() {
	const probe = document.createElement('div');
	probe.style.all = 'initial';
	document.body.appendChild(probe);
	const out = {};
	try {
		const cs = getComputedStyle(probe);
		for (const prop of cs) out[prop] = cs.getPropertyValue(prop);
	} finally {
		probe.remove();
	}
	return out;
}

function readTokens() {
	const out = {};
	const cs = getComputedStyle(document.documentElement);
	for (const prop of cs) {
		if (prop.startsWith('--')) out[prop] = cs.getPropertyValue(prop).trim();
	}
	return out;
}

export default capture;
