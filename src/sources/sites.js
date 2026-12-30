// 하루에 두 번, 아침과 저녁에 읽는 곳(collect.js). 자동으로 읽는 것을 막는 곳은 넣지 않는다.
import * as news from './news.js';
import { arko, balcony, busan, lgart, sac, seensee, sejong, sjac } from './venues.js';
import * as yes24 from './yes24.js';

/** 티켓 오픈 소식을 받는 예매처, 공연장, 제작사. about: 화면에 적는 설명. url: 사람이 열어 볼 공지 주소. whole: 목록에 앞으로 열릴 티켓이 모두 있어서, 사라진 공지는 지워도 되는 곳 */
export const SITES = {
  yes24: { name: 'YES24', about: '콘서트, 뮤지컬, 연극, 클래식', url: 'https://ticket.yes24.com/New/Notice/NoticeMain.aspx', read: yes24, whole: true },
  sejong: { name: '세종문화회관', about: '뮤지컬, 연극, 콘서트', url: 'https://www.sejongpac.or.kr/portal/bbs/B0000049/list.do?menuNo=200440', read: sejong },
  sac: { name: '예술의전당', about: '클래식, 연극, 뮤지컬', url: 'https://www.sac.or.kr/site/main/show/ticketList', read: sac },
  arko: { name: '아르코·대학로예술극장', about: '연극, 음악', url: 'https://theater.arko.or.kr/Product/OpenNotice', read: arko },
  lgart: { name: 'LG아트센터', about: '연극, 뮤지컬', url: 'https://www.lgart.com/community/ko/notice', read: lgart },
  busan: { name: '부산콘서트홀', about: '클래식', url: 'https://classicbusan.busan.go.kr/community/notice', read: busan },
  sjac: { name: '세종예술의전당', about: '클래식, 뮤지컬, 연극', url: 'https://www.sjac.or.kr/base/board/list?boardManagementNo=38&menuLevel=2&menuNo=223', read: sjac },
  balcony: { name: '클럽발코니', about: '클래식', url: 'https://www.clubbalcony.com/board/?db=gallery_2&cate=20', read: balcony },
  seensee: { name: '신시컴퍼니', about: '뮤지컬, 연극', url: 'https://www.iseensee.com/Home/Community/Notice.aspx', read: seensee },
};

/** 취소된 공연을 알아내려고 뉴스까지 더한 것 */
export const PLACES = { ...SITES, news: { name: '연예 뉴스', about: `${news.FEEDS.map(({ name }) => name).join(', ')}에서 취소되거나 미뤄진 공연 찾기`, url: null, read: news } };
