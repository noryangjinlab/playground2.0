import { useEffect, useState } from 'react';
import { apiUrl, fetchApi } from '../../api';
import '../../style/idiocritic.css';

const categories = {
  album: '앨범',
  comic: '만화',
  anime: '애니메이션',
  novel: '소설',
  film: '영화',
};
const legacyCategories = { game: '게임', other: '기타' };
const blank = { title: '', creator: '', category: 'album', rating: '8', note: '' };
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeZone: 'Asia/Seoul' });

function Stars({ rating, onChange }) {
  return <span className="drift-stars">
    {Array.from({ length: 10 }, (_, i) =>
      <span key={i} aria-hidden="true" style={{ '--fill': Math.min(1, Math.max(0, rating - i)) * 100 + '%' }}>★</span>)}
    {onChange && <input aria-label="별점" type="range" min="0.5" max="10" step="0.5" value={rating}
      onChange={event => onChange(event.target.value)} onPointerDown={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        event.preventDefault();
        event.currentTarget.focus();
        onChange(String(Math.max(1, Math.min(20, Math.ceil((event.clientX - rect.left) / rect.width * 20))) / 2));
      }}/>}
  </span>;
}

function Photo({ draft }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (!draft.file) return;
    const url = URL.createObjectURL(draft.file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [draft.file]);
  const url = draft.file ? src : draft.photo && !draft.remove && apiUrl('/bohemian-drift/photos/' + draft.photo);
  return url ? <img className="drift-photo" loading="lazy" src={url} alt={draft.title}/> : null;
}

function ReviewForm({ draft, busy, onChange, onSave, onCancel }) {
  const field = name => ({
    value: draft[name],
    onChange: event => onChange({ ...draft, [name]: event.target.value }),
  });
  return <form className="drift-form" onSubmit={onSave}>
    <h2>{draft.id ? '리뷰 수정' : '리뷰 쓰기'}</h2>
    <fieldset disabled={busy}>
      <label>작품 제목<input {...field('title')} maxLength={160} required/></label>
      <label>아티스트·작가<input {...field('creator')} maxLength={120}/></label>
      <label>분야<select {...field('category')}>
        {Object.entries(categories).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        {Object.hasOwn(legacyCategories, draft.category) &&
          <option value={draft.category}>{legacyCategories[draft.category]}</option>}
      </select></label>
      <div className="drift-note-field">평점 {draft.rating} / 10<br/>
        <Stars rating={draft.rating} onChange={rating => onChange({ ...draft, rating })}/>
      </div>
      <div className="drift-note-field">
        <label>사진 (최대 10 MB)<input key={draft.remove ? 'removed' : 'photo'} type="file" accept="image/jpeg,image/png,image/webp,image/gif"
          onChange={event => onChange({ ...draft, file: event.target.files[0] })}/></label>
        <Photo draft={draft}/>
        {(draft.file || (draft.photo && !draft.remove)) && <button type="button" onClick={() => onChange({ ...draft, file: null, remove: true })}>사진 삭제</button>}
      </div>
      <label className="drift-note-field">감상평<textarea {...field('note')} maxLength={4000} rows={5}/></label>
      <div className="drift-actions">
        <button type="submit">{busy ? '저장 중…' : '저장'}</button>
        <button type="button" onClick={onCancel}>취소</button>
      </div>
    </fieldset>
  </form>;
}

export default function IdiocriticPage() {
  const [catalog, setCatalog] = useState(null);
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    fetchApi('/bohemian-drift', { signal: controller.signal })
      .then(data => setCatalog({
        ...data,
        reviews: data.reviews.map(review => review.category === 'music' ? { ...review, category: 'album' } : review),
      }))
      .catch(() => {
        if (!controller.signal.aborted) setError('리뷰를 불러오지 못했습니다.');
      });
    return () => controller.abort();
  }, []);

  function openForm(review) {
    setError('');
    setDraft(review ? { ...review, rating: String(review.rating) } : { ...blank, category: filter || blank.category });
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const { id, title, category, creator, rating, note } = draft;
      const body = new FormData();
      for (const [key, value] of Object.entries({ title, category, creator, rating, note })) body.set(key, value);
      if (draft.file) body.set('photo', draft.file);
      else if (draft.remove) body.set('remove', 'true');
      const { review } = await fetchApi(id ? `/bohemian-drift/${encodeURIComponent(id)}` : '/bohemian-drift', {
        method: id ? 'PATCH' : 'POST',
        body,
      });
      setCatalog(previous => ({
        ...previous,
        reviews: id ? previous.reviews.map(item => item.id === id ? review : item) : [review, ...previous.reviews],
      }));
      setFilter(Object.hasOwn(categories, review.category) ? review.category : '');
      setDraft(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const reviews = catalog?.reviews.filter(review => !filter || review.category === filter) || [];
  return <div className="drift-page">
    <div className="drift-shell">
      <header className="drift-header">
        <h1>Idiocritic</h1>
      </header>
      <div className="drift-toolbar">
        <nav aria-label="리뷰 분야">
          {[['', '전체'], ...Object.entries(categories)].map(([id, label]) =>
            <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
        </nav>
        {catalog?.canEdit && !draft && <button className="drift-primary" type="button" onClick={() => openForm()}>리뷰 쓰기</button>}
      </div>
      {draft && <ReviewForm draft={draft} busy={busy} onChange={setDraft} onSave={save} onCancel={() => { setDraft(null); setError(''); }}/>}
      {error && <p className="drift-error" role="alert">{error}</p>}
      {!catalog && !error && <p role="status">리뷰를 불러오는 중…</p>}
      {catalog && !reviews.length && <p className="drift-empty">{filter ? '이 분야에 등록된 리뷰가 없습니다.' : '아직 등록된 리뷰가 없습니다.'}</p>}
      <section className="drift-reviews" aria-label="리뷰">
        {reviews.map(review => <article className="drift-review" key={review.id}>
          <Photo draft={review}/>
          <div className="drift-review-top">
            <div>
              <span className="drift-category">{categories[review.category] || legacyCategories[review.category]}</span>
              <h2>{review.title}</h2>
              {review.creator && <p className="drift-creator">{review.creator}</p>}
            </div>
          </div>
          <div className="drift-score"><Stars rating={review.rating}/> {review.rating} / 10</div>
          {review.note && <p className="drift-note">{review.note}</p>}
          <footer>
            <time dateTime={review.createdAt}>{dateFormat.format(new Date(review.createdAt))}</time>
            {catalog.canEdit && !draft && <button type="button" onClick={() => openForm(review)}>수정</button>}
          </footer>
        </article>)}
      </section>
    </div>
  </div>;
}
