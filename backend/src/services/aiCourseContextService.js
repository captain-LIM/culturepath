'use strict';

const pool = require('../config/db');
const placeCacheRepository = require('../repositories/placeCacheRepository');
const { buildForkedFrom } = require('./courseProvenance');

const MAX_TRACKS = 3;
const MAX_PLACES_PER_TRACK = 20;
const MAX_TOTAL_PLACES = 50;

class CourseAccessError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'CourseAccessError';
    this.status = status;
  }
}

function createAiCourseContextService(options = {}) {
  const database = options.pool || pool;
  const places = options.placeRepository || placeCacheRepository;

  async function loadCourseForTransform(courseId, userId) {
  const [[course]] = await database.query(
    `SELECT id, user_id, title, description, is_public, revision,
            forked_from_course_id, forked_from_title, forked_from_author_id,
            forked_from_author_deleted
     FROM courses
     WHERE id = ?`,
    [courseId],
  );
  if (!course) throw new CourseAccessError('코스를 찾을 수 없습니다.', 404);

  const isOwner = String(course.user_id) === String(userId);
  if (!isOwner) {
    throw new CourseAccessError('AI로 다듬으려면 먼저 내 코스로 Fork해야 합니다.', 403);
  }

  const [rows] = await database.query(
    `SELECT track_number, sequence, content_id, place_title, place_address,
            place_category, place_region, place_latitude, place_longitude,
            place_image_url, place_thumbnail_url
     FROM course_tracks
     WHERE course_id = ?
     ORDER BY track_number, sequence`,
    [courseId],
  );
  if (typeof course.title !== 'string' || !course.title.trim() || course.title.length > 255 ||
      typeof (course.description ?? '') !== 'string' || String(course.description || '').length > 2000 ||
      rows.length < 1 || rows.length > MAX_TOTAL_PLACES) {
    throw new CourseAccessError('AI로 변형할 코스 구성이 올바르지 않습니다.', 400);
  }

  const contentIds = rows.map(row => String(row.content_id || '').trim());
  if (contentIds.some(contentId => !contentId)) {
    throw new CourseAccessError('장소 식별자가 없는 코스는 AI로 다듬을 수 없습니다.', 400);
  }
  if (new Set(contentIds).size !== contentIds.length) {
    throw new CourseAccessError('같은 장소가 두 번 담긴 코스는 AI로 다듬을 수 없습니다. 중복된 장소를 하나 빼고 다시 시도해 주세요.', 400);
  }
  // TourAPI 장소는 캐시된 원본 사실로 이름·주소를 채운다. 캐시에 아직 없거나 TourAPI
  // 장소가 아닌 큐레이션 장소(예: 계절 추천 코스의 rec_*)는 사용자가 저장한 코스
  // 값을 그대로 쓴다. 편집은 Backend가 검증된 계획으로 현재 코스 안의 장소만 옮기므로
  // 새 장소가 들어올 수 없다. 캐시 조회가 실패해도 코스 값으로 계속한다.
  const numericIds = contentIds.filter(contentId => /^\d+$/.test(contentId));
  let cachedPlaces = [];
  if (numericIds.length > 0) {
    try {
      cachedPlaces = await places.findPlaces(numericIds) || [];
    } catch {
      cachedPlaces = [];
    }
  }
  const trustedById = new Map(cachedPlaces.map(place => [String(place.contentId), place.summary]));
  const finiteOrNull = value => {
    if (value == null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };

  const byTrack = new Map();
  for (const row of rows) {
    const contentId = String(row.content_id || '').trim();
    const trackNumber = Number(row.track_number);
    if (!Number.isSafeInteger(trackNumber) || trackNumber < 1 || trackNumber > MAX_TRACKS) {
      throw new CourseAccessError('AI로 변형할 Day 구성이 올바르지 않습니다.', 400);
    }
    if (!byTrack.has(trackNumber)) byTrack.set(trackNumber, []);
    if (byTrack.get(trackNumber).length >= MAX_PLACES_PER_TRACK) {
      throw new CourseAccessError('한 Day의 장소 수가 AI 변형 제한을 초과합니다.', 400);
    }
    const trusted = trustedById.get(contentId);
    const usableTrusted = trusted && typeof trusted.title === 'string' &&
      trusted.title.trim() && trusted.title.length <= 200;
    const title = usableTrusted ? trusted.title : String(row.place_title || '').trim().slice(0, 200);
    if (!title) {
      throw new CourseAccessError('이름이 없는 장소가 포함된 코스는 AI로 다듬을 수 없습니다.', 400);
    }
    byTrack.get(trackNumber).push({
      contentId,
      title,
      address: String((usableTrusted ? trusted.address : row.place_address) || ''),
      category: String((usableTrusted ? (trusted.category || trusted.cultures?.[0]) : row.place_category) || ''),
      region: usableTrusted
        ? (trusted.regionName == null ? (row.place_region ?? null) : String(trusted.regionName))
        : (row.place_region == null ? null : String(row.place_region)),
      tel: String((usableTrusted && trusted.tel) || ''),
      openTime: String((usableTrusted && trusted.openTime) || ''),
      // 코스에 저장된 좌표·사진 주소를 유지해야 앱이 변경안을 저장할 때 지도와 사진이
      // 지워지지 않는다. 캐시 원본에만 있으면 그것을 쓴다.
      latitude: finiteOrNull(row.place_latitude) ?? finiteOrNull(usableTrusted ? trusted.latitude : null),
      longitude: finiteOrNull(row.place_longitude) ?? finiteOrNull(usableTrusted ? trusted.longitude : null),
      imageUrl: row.place_image_url || (usableTrusted ? trusted.imageUrl : null) || null,
      thumbnailUrl: row.place_thumbnail_url || (usableTrusted ? trusted.thumbnailUrl : null) || null,
    });
  }
  const tracks = Array.from({ length: MAX_TRACKS }, (_, index) => ({
    trackNumber: index + 1,
    places: byTrack.get(index + 1) || [],
  }));
  if (tracks.length === 0 || tracks.every(track => track.places.length === 0)) {
    throw new CourseAccessError('AI로 변형할 장소가 없습니다.', 400);
  }
  return {
    id: Number(course.id),
    title: String(course.title),
    description: String(course.description || ''),
    isPublic: Boolean(course.is_public),
    isOwner,
    revision: Number(course.revision || 1),
    forkedFrom: buildForkedFrom(course),
    tracks,
  };
  }

  return Object.freeze({ loadCourseForTransform });
}

const defaultService = createAiCourseContextService();

module.exports = {
  CourseAccessError,
  createAiCourseContextService,
  loadCourseForTransform: (...args) => defaultService.loadCourseForTransform(...args),
};
