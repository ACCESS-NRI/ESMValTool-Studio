// Report markup is parsed on the server. Only escaped text and authenticated
// output blobs enter this viewer; report links never become image navigations.
const figureGallery = {data: null, job: null, filtered: [], page: 0, pageSize: 12,
  urls: [], thumbnailRequest: 0, viewerRequest: 0, selected: null, pdfPage: 0};

function clearFigureThumbnails() {
  figureGallery.thumbnailRequest++;
  figureGallery.observer?.disconnect();
  figureGallery.thumbnails?.abort();
  for (const url of figureGallery.urls) URL.revokeObjectURL(url);
  figureGallery.urls = [];
}
function clearFigurePreview() {
  figureGallery.viewerRequest++;
  figureGallery.preview?.abort();
  if (figureGallery.previewUrl) URL.revokeObjectURL(figureGallery.previewUrl);
  figureGallery.previewUrl = null;
  $('figureCanvas').replaceChildren();
}
function clearFigureGallery() {
  if ($('figureViewer').open) $('figureViewer').close();
  clearFigurePreview(); clearFigureThumbnails();
  figureGallery.data = null; figureGallery.job = null; figureGallery.selected = null;
  figureGallery.filtered = []; figureGallery.page = 0;
  $('reportGallery').hidden = true;
  $('figureCards').replaceChildren(); $('reportOverview').replaceChildren();
}
function figureFileUrl(job, path, {page = 0, download = false} = {}) {
  const url = appUrl(`api${resultApiBase(job)}/output`);
  url.searchParams.set('path', path);
  if (download) url.searchParams.set('download', 'true');
  else url.searchParams.set('page', page);
  return url;
}
function renderFigureGallery(data, job) {
  figureGallery.data = data; figureGallery.job = job;
  $('reportOverview').innerHTML = `<div class="figure-overview-heading"><div><div class="eyebrow">RUN RESULTS</div><h2>${escapeHtml(data.title)}</h2></div><span class="figure-total">${data.figures.length} ${data.figures.length === 1 ? 'figure' : 'figures'}</span></div>
    ${data.description.map(text => `<p class="figure-description">${escapeHtml(text)}</p>`).join('')}
    ${data.sections.length ? `<div class="figure-metadata">${data.sections.map(section => `<details><summary>${escapeHtml(section.title)} <span>${section.items.length}</span></summary><ul>${section.items.map(item => `<li>${escapeHtml(item.text)}${item.links.filter(link => /^https?:\/\//.test(link.url)).map(link => ` <a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">Open link ↗</a>`).join('')}</li>`).join('')}</ul></details>`).join('')}</div>` : ''}
    ${!data.path ? '<p class="hint">Figures available so far. Report information and captions appear when ESMValTool writes its report.</p>' : ''}
    ${data.warnings.map(text => `<p class="hint" role="status">${escapeHtml(text)}</p>`).join('')}`;
  const diagnostics = [...new Set(data.figures.map(figure => figure.diagnostic).filter(Boolean))].sort();
  $('figureDiagnostic').innerHTML = '<option value="">All diagnostics</option>' + diagnostics.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  $('figureSearch').value = ''; $('figureKind').value = '';
  $('reportGallery').hidden = false;
  filterReportFigures();
}
function filterReportFigures() {
  if (!figureGallery.data) return;
  const query = $('figureSearch').value.trim().toLowerCase();
  const diagnostic = $('figureDiagnostic').value;
  const kind = $('figureKind').value;
  figureGallery.filtered = figureGallery.data.figures.filter(figure =>
    (!diagnostic || figure.diagnostic === diagnostic) && (!kind || figure.kind === kind) &&
    (!query || [figure.caption, figure.path, figure.diagnostic, figure.script, ...figure.tags].join(' ').toLowerCase().includes(query)));
  figureGallery.page = 0;
  renderFigureCards();
}
function renderFigureCards() {
  clearFigureThumbnails();
  const {filtered, page, pageSize, job} = figureGallery;
  const start = page * pageSize;
  const figures = filtered.slice(start, start + pageSize);
  $('figureCount').textContent = `${filtered.length} of ${figureGallery.data.figures.length} figures${filtered.length ? ' · Select a figure to explore' : ''}`;
  $('figurePage').textContent = filtered.length ? `${start + 1}–${Math.min(start + pageSize, filtered.length)} of ${filtered.length}` : '0 figures';
  $('figurePreviousPage').disabled = page === 0;
  $('figureNextPage').disabled = start + pageSize >= filtered.length;
  $('figureCards').innerHTML = figures.map((figure, index) => `<button class="figure-card" type="button" data-figure-index="${start + index}" aria-label="Open figure: ${escapeHtml(figure.caption || figure.name)}">
    <span class="figure-thumbnail"><span class="figure-placeholder">${figure.available ? 'Loading preview…' : 'Preview unavailable · select for details'}</span></span>
    <span class="figure-card-body"><span class="figure-card-group">${escapeHtml(figure.diagnostic || 'Run output')} <span>${escapeHtml(figure.name.split('.').pop().toUpperCase())}</span></span>
    <strong>${escapeHtml(figure.caption || figure.name)}</strong><small>${escapeHtml(figure.script || figure.name)}</small></span></button>`).join('') ||
    `<p class="empty">${figureGallery.data.figures.length ? 'No figures match these filters.' : 'No figures yet. Refresh results after the run writes its plots, or inspect the available files.'}</p>`;
  const request = figureGallery.thumbnailRequest;
  const controller = figureGallery.thumbnails = new AbortController();
  const pending = [];
  let active = 0;
  const pump = () => {
    while (pending.length && active < 4 && !controller.signal.aborted) {
      const card = pending.shift();
      const figure = filtered[Number(card.dataset.figureIndex)];
      active++;
      (async () => {
        try {
          const response = await outputResponse(figureFileUrl(job, figure.preview_path), {signal: controller.signal});
          const blob = await response.blob();
          if (request !== figureGallery.thumbnailRequest) return;
          const url = URL.createObjectURL(blob); figureGallery.urls.push(url);
          const image = document.createElement('img'); image.alt = ''; image.decoding = 'async';
          image.onload = () => card.querySelector('.figure-placeholder')?.remove();
          image.onerror = () => { image.remove(); const placeholder = card.querySelector('.figure-placeholder'); if (placeholder) placeholder.textContent = 'Preview unavailable · select for details'; };
          image.src = url; card.querySelector('.figure-thumbnail').append(image);
        } catch (error) {
          if (request === figureGallery.thumbnailRequest && error.name !== 'AbortError') card.querySelector('.figure-placeholder').textContent = error.message;
        } finally { active--; pump(); }
      })();
    }
  };
  figureGallery.observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      figureGallery.observer.unobserve(entry.target); pending.push(entry.target);
    }
    pump();
  }, {rootMargin: '200px'});
  $('figureCards').querySelectorAll('[data-figure-index]').forEach(card => {
    if (filtered[Number(card.dataset.figureIndex)].available) figureGallery.observer.observe(card);
  });
}
async function openReportFigure(index, page = 0) {
  const figure = figureGallery.filtered[index];
  if (!figure) return;
  clearFigurePreview();
  figureGallery.selected = index; figureGallery.pdfPage = page;
  const request = figureGallery.viewerRequest;
  const controller = figureGallery.preview = new AbortController();
  const job = figureGallery.job;
  $('figurePosition').textContent = `FIGURE ${index + 1} OF ${figureGallery.filtered.length}${figure.diagnostic ? ' · ' + figure.diagnostic : ''}`;
  $('figureViewerTitle').textContent = figure.name;
  $('figureCaption').textContent = figure.caption || 'No caption was provided for this figure.';
  $('figureFilePath').textContent = [figure.script, figure.path].filter(Boolean).join(' · ');
  $('figureActionStatus').textContent = '';
  $('figureLinks').innerHTML = figure.links.map((link, i) => `<button class="button ghost small-button" type="button" data-figure-link="${i}">Download ${escapeHtml(link.label)}</button>`).join('');
  $('figurePrevious').disabled = index === 0;
  $('figureNext').disabled = index + 1 >= figureGallery.filtered.length;
  $('figureZoom').setAttribute('aria-pressed', 'false'); $('figureZoom').textContent = 'Actual size';
  $('figureCanvas').classList.remove('actual-size');
  $('figureCanvas').innerHTML = '<p class="empty" role="status">Loading figure…</p>';
  $('figurePdfPages').hidden = true;
  if (!$('figureViewer').open) $('figureViewer').showModal();
  try {
    const response = await outputResponse(figureFileUrl(job, figure.kind === 'pdf' ? figure.path : figure.preview_path, {page}), {signal: controller.signal});
    const blob = await response.blob();
    if (request !== figureGallery.viewerRequest || job !== figureGallery.job) return;
    const image = document.createElement('img'); image.alt = figure.caption || figure.name;
    image.onerror = () => { if (request === figureGallery.viewerRequest) $('figureCanvas').textContent = 'This image could not be displayed. Download the figure to inspect it.'; };
    figureGallery.previewUrl = URL.createObjectURL(blob); image.src = figureGallery.previewUrl;
    $('figureCanvas').replaceChildren(image);
    if (figure.kind === 'pdf') {
      const pages = Number(response.headers.get('X-Studio-Pages')) || 1;
      $('figurePdfPage').textContent = `Page ${page + 1} of ${pages}`;
      $('figurePdfPrevious').disabled = page === 0;
      $('figurePdfNext').disabled = page + 1 >= pages;
      $('figurePdfPages').hidden = false;
    }
  } catch (error) {
    if (request === figureGallery.viewerRequest && error.name !== 'AbortError') $('figureCanvas').textContent = error.message;
  }
}
async function downloadFigureFile(path) {
  const job = figureGallery.job;
  const request = figureGallery.viewerRequest;
  $('figureActionStatus').textContent = 'Preparing download…';
  try {
    const link = document.createElement('a'); link.download = path.split('/').pop();
    const url = figureFileUrl(job, path, {download: true});
    if (accessToken) {
      const response = await outputResponse(url);
      link.href = URL.createObjectURL(await response.blob());
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } else link.href = url; // Stream large originals through the ARE session.
    document.body.append(link); link.click(); link.remove();
    if (request === figureGallery.viewerRequest) $('figureActionStatus').textContent = 'Download requested.';
  } catch (error) {
    if (request === figureGallery.viewerRequest) $('figureActionStatus').textContent = error.message;
  }
}
function initFigureGallery() {
  $('figureSearch').addEventListener('input', filterReportFigures);
  for (const id of ['figureDiagnostic', 'figureKind']) $(id).addEventListener('change', filterReportFigures);
  $('figureReset').addEventListener('click', () => {
    $('figureSearch').value = $('figureDiagnostic').value = $('figureKind').value = ''; filterReportFigures();
  });
  $('figureCards').addEventListener('click', event => {
    const card = event.target.closest('[data-figure-index]');
    if (card) openReportFigure(Number(card.dataset.figureIndex));
  });
  for (const [id, step] of [['figurePreviousPage', -1], ['figureNextPage', 1]]) $(id).addEventListener('click', () => {
    figureGallery.page += step; renderFigureCards(); $('figureCount').scrollIntoView({block: 'nearest'});
  });
  for (const [id, step] of [['figurePrevious', -1], ['figureNext', 1]]) $(id).addEventListener('click', () => openReportFigure(figureGallery.selected + step));
  for (const [id, step] of [['figurePdfPrevious', -1], ['figurePdfNext', 1]]) $(id).addEventListener('click', () => openReportFigure(figureGallery.selected, figureGallery.pdfPage + step));
  $('closeFigureViewer').addEventListener('click', () => $('figureViewer').close());
  $('figureViewer').addEventListener('close', clearFigurePreview);
  document.addEventListener('keydown', event => {
    if (!$('figureViewer').open || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); openReportFigure(figureGallery.selected + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  $('figureZoom').addEventListener('click', () => {
    const zoom = $('figureCanvas').classList.toggle('actual-size');
    $('figureZoom').setAttribute('aria-pressed', String(zoom)); $('figureZoom').textContent = zoom ? 'Fit to window' : 'Actual size';
  });
  $('figureDownload').addEventListener('click', () => downloadFigureFile(figureGallery.filtered[figureGallery.selected].path));
  $('figureLinks').addEventListener('click', event => {
    const button = event.target.closest('[data-figure-link]');
    if (button) downloadFigureFile(figureGallery.filtered[figureGallery.selected].links[Number(button.dataset.figureLink)].path);
  });
}
