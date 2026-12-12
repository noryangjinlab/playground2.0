import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi } from '../../api';

const endpoint = '/photo-album';
const photoUrl = photo => apiUrl(`${endpoint}/photos/${photo}`);

export default function PhotoAlbum() {
  const inputRef = useRef(null);
  const [photos, setPhotos] = useState(null);
  const [selectedPhoto, setSelectedPhoto] = useState(null);
  const [canUpload, setCanUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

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
  }, []);

  async function uploadPhoto(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file || uploading) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('사진 한 장은 10MB까지 올릴 수 있습니다.');
      return;
    }

    setError('');
    setUploading(true);
    const body = new FormData();
    body.append('photo', file);
    try {
      const { photo } = await fetchApi(endpoint, { method: 'POST', body });
      setPhotos(previous => [photo, ...previous]);
      setSelectedPhoto(photo);
    } catch (failure) {
      setError(failure.message);
      if (failure.status === 403) setCanUpload(false);
    } finally {
      setUploading(false);
    }
  }

  const photo = selectedPhoto || photos?.[0];
  return <>
    {photo ? <a className="portal-gallery" href={photoUrl(photo)} target="_blank" rel="noreferrer"
      aria-label="선택한 사진 원본 보기 (새 탭)">
      <img src={photoUrl(photo)} alt="선택한 사진" loading="lazy"/>
    </a> : <div className="portal-gallery portal-gallery-empty">
      {photos ? '아직 등록된 사진이 없습니다.' : !error && <span role="status">사진을 불러오는 중…</span>}
    </div>}
    {photos?.length > 1 && <div className="portal-thumbnails" role="group" aria-label="사진 선택">
      {photos.map((item, index) => <button type="button" key={item} aria-label={`사진 ${index + 1}`}
        aria-pressed={photo === item} onClick={() => setSelectedPhoto(item)}>
        <img src={photoUrl(item)} alt="" loading="lazy"/>
      </button>)}
    </div>}
    {canUpload && photos && <div className="portal-gallery-actions">
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={uploadPhoto}/>
      <button type="button" disabled={uploading} onClick={() => inputRef.current?.click()}>사진 올리기</button>
      {uploading && <span role="status">올리는 중…</span>}
    </div>}
    {error && <p className="portal-gallery-error" role="alert">{error}</p>}
  </>;
}
