import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi } from '../../api';

const endpoint = '/photo-album';
const photoPath = photo => `${endpoint}/photos/${photo}`;

export function PhotoAlbumPage() {
  return <section className="portal-album-page">
    <div className="portal-album-content">
      <h1>사진첩</h1>
      <PhotoAlbum detail/>
    </div>
  </section>;
}

export default function PhotoAlbum({ detail = false }) {
  const inputRef = useRef(null);
  const replacementRef = useRef(null);
  const [photos, setPhotos] = useState(null);
  const [photoVersions, setPhotoVersions] = useState({});
  const [selectedPhoto, setSelectedPhoto] = useState(null);
  const [canUpload, setCanUpload] = useState(false);
  const [pendingMessage, setPendingMessage] = useState('');
  const [error, setError] = useState('');
  const photo = selectedPhoto || photos?.[0];

  function photoUrl(id) {
    const version = photoVersions[id];
    return apiUrl(version ? `${photoPath(id)}?v=${version}` : photoPath(id));
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchApi(endpoint, { signal: controller.signal })
      .then(data => setPhotos(data.photos))
      .catch(() => {
        if (!controller.signal.aborted) setError('사진첩을 불러오지 못했습니다.');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!detail) return;
    let controller;
    function checkAdmin() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      fetchApi('/auth/me', { signal })
        .then(user => { if (!signal.aborted) setCanUpload(Boolean(user.isAdmin)); })
        .catch(() => { if (!signal.aborted) setCanUpload(false); });
    }
    checkAdmin();
    window.addEventListener('auth-changed', checkAdmin);
    return () => {
      controller.abort();
      window.removeEventListener('auth-changed', checkAdmin);
    };
  }, [detail]);

  function chooseFile(replacement = null) {
    replacementRef.current = replacement;
    inputRef.current?.click();
  }

  function showError(failure) {
    setError(failure.message);
    if (failure.status === 403) setCanUpload(false);
  }

  async function savePhoto(event) {
    const file = event.currentTarget.files[0];
    const replacement = replacementRef.current;
    event.currentTarget.value = '';
    if (!file || pendingMessage) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('사진 한 장은 10MB까지 올릴 수 있습니다.');
      return;
    }

    setError('');
    setPendingMessage(replacement ? '교체하는 중…' : '올리는 중…');
    const body = new FormData();
    body.append('photo', file);
    try {
      const { photo: savedPhoto } = await fetchApi(replacement ? photoPath(replacement) : endpoint, {
        method: replacement ? 'PATCH' : 'POST', body,
      });
      if (replacement) {
        setPhotoVersions(previous => ({ ...previous, [savedPhoto]: (previous[savedPhoto] || 0) + 1 }));
      } else {
        setPhotos(previous => [savedPhoto, ...previous]);
        setSelectedPhoto(savedPhoto);
      }
    } catch (failure) {
      showError(failure);
    } finally {
      setPendingMessage('');
    }
  }

  async function deletePhoto() {
    if (!photo || pendingMessage || !window.confirm('선택한 사진을 삭제할까요?')) return;
    setError('');
    setPendingMessage('삭제하는 중…');
    try {
      await fetchApi(photoPath(photo), { method: 'DELETE' });
      setPhotos(previous => previous.filter(item => item !== photo));
      setSelectedPhoto(previous => previous === photo ? null : previous);
    } catch (failure) {
      showError(failure);
    } finally {
      setPendingMessage('');
    }
  }

  const galleryClass = detail ? 'portal-gallery' : 'portal-gallery portal-gallery-preview';
  return <>
    {detail && canUpload && photos && <div className="portal-gallery-actions">
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={savePhoto}/>
      <button type="button" disabled={Boolean(pendingMessage)} onClick={() => chooseFile()}>사진 올리기</button>
      {photo && <>
        <button type="button" disabled={Boolean(pendingMessage)} onClick={() => chooseFile(photo)}>사진 교체</button>
        <button type="button" disabled={Boolean(pendingMessage)} onClick={deletePhoto}>사진 삭제</button>
      </>}
      {pendingMessage && <span role="status">{pendingMessage}</span>}
    </div>}
    {photo ? <a className={galleryClass} href={photoUrl(photo)} target="_blank" rel="noreferrer"
      aria-label="선택한 사진 원본 보기 (새 탭)">
      <img src={photoUrl(photo)} alt="선택한 사진" loading="lazy"/>
    </a> : <div className={`${galleryClass} portal-gallery-empty`}>
      {photos ? '아직 등록된 사진이 없습니다.' : !error && <span role="status">사진을 불러오는 중…</span>}
    </div>}
    {photos?.length > 1 && <div className="portal-thumbnails" role="group" aria-label="사진 선택">
      {photos.map((item, index) => <button type="button" key={item} aria-label={`사진 ${index + 1}`}
        aria-pressed={photo === item} onClick={() => setSelectedPhoto(item)}>
        <img src={photoUrl(item)} alt="" loading="lazy"/>
      </button>)}
    </div>}
    {error && <p className="portal-gallery-error" role="alert">{error}</p>}
  </>;
}
