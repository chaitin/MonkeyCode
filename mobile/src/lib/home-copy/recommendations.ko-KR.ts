/**
 * [INPUT]: ./types의 HomeRecommendation에 의존합니다.
 * [OUTPUT]: 한국어 홈 추천 작업(발췌).
 * [POS]: 한국어 추천 문구. 부족하면 zh-CN으로 대체됩니다.
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: '매주 쓰는 주간 보고 템플릿',
    category: '글쓰기',
    cover: 'report',
    prompt:
      '매주 재사용할 주간 보고 템플릿을 만들어 주세요: 제품 관리자가 직속 상사에게 보고하는 형식으로 진행 상황, 지표, 위험, 다음 주 계획 네 항목을 넣고 항목마다 작성 예시를 한 줄씩 붙여 주세요. 전체는 400자 이내로 하고 끝에 가독성을 높이는 제안 세 가지를 덧붙여 주세요.',
  },
  {
    id: 'monthly-review',
    title: '월간 회고 작성법',
    category: '글쓰기',
    cover: 'report',
    prompt:
      '월간 업무 요약을 써 주세요: 운영 직무이고 이번 달에 행사 세 번과 신규 채널 테스트 한 번을 진행했습니다. 성과, 지표, 문제, 다음 달 계획 네 문단으로 구성하고 문단마다 150자 정도로 하며 형용사를 남발하지 마세요.',
  },
  {
    id: 'travel-plan',
    title: '2박 3일 일정 짜기',
    category: '여행',
    cover: 'travel',
    prompt:
      '교토로 떠나는 2박 3일 일정을 짜 주세요: 두 명, 1인당 80만 원 예산, 도보 이동과 현지 음식을 우선합니다. 하루에 주요 명소 두 곳과 대안 한 곳, 이동 수단과 식사 제안을 함께 넣어 주세요.',
  },
  {
    id: 'trip-packing',
    title: '출장 짐 목록',
    category: '여행',
    cover: 'travel',
    prompt:
      '4일 출장 짐 목록을 만들어 주세요: 목적지는 상하이, 11월, 공식 발표가 한 번 있습니다. 서류, 의류, 전자기기, 세면도구 네 묶음으로 나누고 묶음마다 여덟 개를 넘지 않게 해 주세요.',
  },
  {
    id: 'data-summary',
    title: '매출 데이터 요약',
    category: '데이터',
    cover: 'data',
    prompt:
      '이 월간 매출 데이터를 요약해 주세요: 먼저 핵심 발견 세 가지를 꼽고 200자 이내의 결론을 쓴 뒤 실행 가능한 다음 단계 두 가지를 제안해 주세요.',
  },
  {
    id: 'survey-analysis',
    title: '설문 결과 분석',
    category: '데이터',
    cover: 'data',
    prompt:
      '설문 결과를 분석할 틀을 설계해 주세요: 유효 응답 300건, 5점 리커트 척도입니다. 교차 분석 방식, 신뢰도 확인, 각 시각화를 고른 이유를 설명해 주세요.',
  },
];