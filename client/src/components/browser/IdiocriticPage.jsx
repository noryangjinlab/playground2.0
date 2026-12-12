import { useEffect, useState } from 'react';
import { fetchApi } from '../../api';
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
      <label>평점 (10점 만점)<input {...field('rating')} type="number" min="1" max="10" step="1" required/></label>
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
      const { review } = await fetchApi(id ? `/bohemian-drift/${encodeURIComponent(id)}` : '/bohemian-drift', {
        method: id ? 'PATCH' : 'POST',
        body: JSON.stringify({ title, category, creator, rating: Number(rating), note }),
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
        <p>앨범, 만화, 애니메이션, 소설, 영화에 대한 개인 평점.</p>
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
          <div className="drift-review-top">
            <div>
              <span className="drift-category">{categories[review.category] || legacyCategories[review.category]}</span>
              <h2>{review.title}</h2>
              {review.creator && <p className="drift-creator">{review.creator}</p>}
            </div>
            <p className="drift-rating" aria-label={`10점 만점에 ${review.rating}점`}>{review.rating}<small> / 10</small></p>
          </div>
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
