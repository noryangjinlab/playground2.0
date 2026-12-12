import { cbtExams } from './cbtExams.js';

export const sitePreview = {
  path: '/',
  title: 'noryangjinLAB 2.0',
  description: 'noryangjinLAB의 온라인 데스크톱.',
  image: '/logo/favicon1.png',
};

export const explorerSharePages = [
  {
    page: 'idiocritic',
    path: '/idiocritic/',
    title: 'Idiocritic',
    description: '앨범, 만화, 애니메이션, 소설, 영화에 대한 개인 리뷰와 평점.',
    image: '/logo/abbey-road.png',
  },
  {
    page: 'passbank',
    path: '/cbt/',
    title: 'cbt 문제은행',
    description: '자격증을 선택하고 필기 문제를 풀어 보세요.',
    image: '/logo/cbt.png',
  },
  ...cbtExams.map(exam => ({
    page: exam.page,
    path: exam.sharePath,
    title: `${exam.title} ${exam.detail} · cbt 문제은행`,
    description: `${exam.title} ${exam.detail} 문제를 풀고 정답과 해설을 확인하세요.`,
    image: '/logo/cbt.png',
  })),
];
