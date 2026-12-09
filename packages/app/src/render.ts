/**
 * The v0.1 shell's view in plain DOM (residue C11-05; Preact arrives with C13's widget host): a
 * heading "Trip"; "Not paired" with no source; "No data yet" with a source and no bundle; else a
 * list "Trips", one item per trip with its name and dates; and, once a source exists, the
 * "Export outbox" button.
 */

export interface TripRow {
  id: string;
  name: string;
  start: string;
  end: string;
}

export interface ShellView {
  paired: boolean;
  /** `null`: no bundle yet. */
  trips: TripRow[] | null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function render(root: HTMLElement, view: ShellView, onExport: () => void): void {
  const nodes: HTMLElement[] = [el('h1', 'Trip')];
  if (!view.paired) {
    nodes.push(el('p', 'Not paired'));
  } else {
    if (view.trips === null) {
      nodes.push(el('p', 'No data yet'));
    } else {
      const list = el('ul');
      list.setAttribute('aria-label', 'Trips');
      for (const trip of view.trips) {
        const item = el('li');
        item.dataset['trip'] = trip.id;
        item.append(el('span', trip.name), ' ', el('span', `${trip.start} – ${trip.end}`));
        list.append(item);
      }
      nodes.push(list);
    }
    const button = el('button', 'Export outbox');
    button.type = 'button';
    button.addEventListener('click', onExport);
    nodes.push(button);
  }
  root.replaceChildren(...nodes);
}
