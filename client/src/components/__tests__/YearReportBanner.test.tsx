import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YearReportBanner from '../YearReportBanner';

function renderAt(date: Date) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(date);
  render(
    <MemoryRouter>
      <YearReportBanner householdId={1} />
    </MemoryRouter>
  );
}

describe('연말 결산 알림', () => {
  afterEach(() => vi.useRealTimers());

  it('12월엔 그해 결산을 권한다', () => {
    renderAt(new Date(2026, 11, 5));
    expect(screen.getByText('🎁 우리의 2026 결산이 준비됐어요')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '한 해 돌아보기' })).toHaveAttribute('href', '/report?year=2026');
  });

  it.each([
    ['1월', new Date(2027, 0, 1)],
    ['6월', new Date(2027, 5, 15)],
    ['11월', new Date(2026, 10, 30)],
  ])('%s엔 보이지 않는다', (_n, date) => {
    renderAt(date);
    expect(screen.queryByText(/결산이 준비됐어요/)).not.toBeInTheDocument();
  });
});
