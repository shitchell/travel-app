// Frames the app at `?app=<url>`: the start route (control) and the pairing route.
const app = new URL(location.href).searchParams.get('app');
const main = document.querySelector('main');
if (app !== null && main !== null) {
  for (const [title, hash] of [
    ['control', '#/'],
    ['pairing', '#/pair'],
  ]) {
    const frame = document.createElement('iframe');
    frame.title = title;
    frame.name = title;
    frame.src = new URL(hash, app).href;
    frame.width = '600';
    frame.height = '400';
    main.append(frame);
  }
}
