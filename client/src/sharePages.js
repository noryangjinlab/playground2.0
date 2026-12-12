import { cbtExams } from './cbtExams.js';

export const sitePreview = {
  path: '/',
  title: 'welcome to noryangjinLAB™',
  description: 'noryangjinLAB™ since 2023',
  image: '/logo/favicon1.png',
};

const cbtPreview = {
  page: 'passbank',
  path: '/cbt/',
  title: 'cbt 문제은행',
  description: 'cbt 문제은행 @noryangjinLAB™',
  image: '/logo/cbt.png',
};

export const explorerSharePages = [
  {
    page: 'idiocritic',
    path: '/idiocritic/',
    title: 'Idiocritic',
    description: '',
    image: '/logo/abbey-road.png',
  },
  cbtPreview,
  ...cbtExams.map(exam => ({ ...cbtPreview, page: exam.page, path: exam.sharePath })),
];
