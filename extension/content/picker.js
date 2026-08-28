/**
 * Element picker — choose the section to convert.
 *
 * Injected on demand rather than declared in the manifest, so an ordinary page
 * visit runs none of this. Everything it adds to the page is removed when the
 * pick ends, including on Escape, because a picker that cannot be dismissed
 * makes the page unusable.
 */

(() => {
	// Injection is repeatable — the popup can be opened twice — so a second run
	// must not stack two pickers on the page.
	if (window.__elementcopierPicker) {
		window.__elementcopierPicker.cancel();
		return;
	}

	const HIGHLIGHT_ID = 'elementcopier-highlight';
	const LABEL_ID = 'elementcopier-label';

	const highlight = document.createElement('div');
	highlight.id = HIGHLIGHT_ID;
	Object.assign(highlight.style, {
		position: 'fixed',
		pointerEvents: 'none',
		zIndex: '2147483647',
		border: '2px solid #2563eb',
		background: 'rgba(37, 99, 235, 0.12)',
		borderRadius: '2px',
		transition: 'all 60ms ease-out',
		display: 'none',
	});

	const label = document.createElement('div');
	label.id = LABEL_ID;
	Object.assign(label.style, {
		position: 'fixed',
		pointerEvents: 'none',
		zIndex: '2147483647',
		font: '12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
		color: '#fff',
		background: '#2563eb',
		padding: '3px 6px',
		borderRadius: '3px',
		whiteSpace: 'nowrap',
		display: 'none',
	});

	document.documentElement.append(highlight, label);

	let current = null;

	/** A short, readable name for what is under the pointer. */
	function describe(el) {
		const tag = el.tagName.toLowerCase();
		const id = el.id ? `#${el.id}` : '';
		const cls = (typeof el.className === 'string' ? el.className : '')
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((c) => `.${c}`)
			.join('');
		const r = el.getBoundingClientRect();
		return `${tag}${id}${cls}  ${Math.round(r.width)}×${Math.round(r.height)}`;
	}

	function paint(el) {
		const r = el.getBoundingClientRect();
		Object.assign(highlight.style, {
			display: 'block',
			left: `${r.left}px`,
			top: `${r.top}px`,
			width: `${r.width}px`,
			height: `${r.height}px`,
		});

		label.textContent = describe(el);
		label.style.display = 'block';
		// Above the box, unless it is against the top of the viewport.
		label.style.left = `${Math.max(4, r.left)}px`;
		label.style.top = r.top > 24 ? `${r.top - 22}px` : `${r.bottom + 4}px`;
	}

	function onMove(event) {
		const el = document.elementFromPoint(event.clientX, event.clientY);
		if (!el || el === highlight || el === label) return;
		current = el;
		paint(el);
	}

	/**
	 * Widen or narrow the selection without moving the pointer.
	 *
	 * The element under the cursor is rarely the one worth converting — a card
	 * is usually two or three levels above the text being pointed at.
	 */
	function onKey(event) {
		if (event.key === 'Escape') {
			cancel();
			return;
		}
		if (!current) return;

		if (event.key === 'ArrowUp' && current.parentElement && current.parentElement !== document.documentElement) {
			current = current.parentElement;
			paint(current);
			event.preventDefault();
		} else if (event.key === 'ArrowDown' && current.firstElementChild) {
			current = current.firstElementChild;
			paint(current);
			event.preventDefault();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			choose(current);
		}
	}

	function onClick(event) {
		event.preventDefault();
		event.stopPropagation();
		const el = document.elementFromPoint(event.clientX, event.clientY);
		if (el) choose(el);
	}

	function teardown() {
		document.removeEventListener('mousemove', onMove, true);
		document.removeEventListener('click', onClick, true);
		document.removeEventListener('keydown', onKey, true);
		highlight.remove();
		label.remove();
		delete window.__elementcopierPicker;
	}

	function cancel() {
		teardown();
		chrome.runtime.sendMessage({ type: 'picker-cancelled' });
	}

	function choose(el) {
		// A stable path back to this element, because the conversion runs in a
		// second injection and the element object cannot cross that boundary.
		const path = cssPath(el);
		teardown();
		chrome.runtime.sendMessage({ type: 'picker-chose', path, label: describe(el) });
	}

	/**
	 * A selector that finds this element again.
	 *
	 * An id ends the walk; otherwise each step is the tag plus its position
	 * among siblings of the same tag, which is unambiguous whatever the page's
	 * class names look like.
	 */
	function cssPath(el) {
		if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) {
			return `#${CSS.escape(el.id)}`;
		}

		const steps = [];
		let node = el;

		while (node && node.nodeType === Node.ELEMENT_NODE && node !== document.documentElement) {
			const tag = node.tagName.toLowerCase();

			if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
				steps.unshift(`#${CSS.escape(node.id)}`);
				break;
			}

			const siblings = Array.from(node.parentElement?.children || []).filter(
				(s) => s.tagName === node.tagName
			);
			steps.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag);
			node = node.parentElement;
		}

		return steps.join(' > ');
	}

	document.addEventListener('mousemove', onMove, true);
	document.addEventListener('click', onClick, true);
	document.addEventListener('keydown', onKey, true);

	window.__elementcopierPicker = { cancel };
})();
