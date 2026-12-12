import { cbtExams } from '../../cbtExams.js';

export default function PassbankPage({ exam, onNavigate }) {
  if (!exam) return <div className="passbank-page">
    <section className="passbank-selection">
      <h1>cbt 문제은행</h1>
      <p>공부할 자격증을 선택하세요.</p>
      <div className="passbank-exams">
        {cbtExams.map(item => <button type="button" key={item.page} onClick={() => onNavigate(item.page)}>
          <strong>{item.title}</strong>
          <span>{item.detail}</span>
        </button>)}
      </div>
    </section>
  </div>;

  return <div className="passbank-page">
    <div className="passbank-exam-toolbar">
      <button type="button" onClick={() => onNavigate('passbank')}>← 자격증 목록</button>
    </div>
    <iframe src={exam.path} title={`${exam.title} · ${exam.detail}`}/>
  </div>;
}
