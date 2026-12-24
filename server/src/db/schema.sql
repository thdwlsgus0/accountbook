-- 공용가계부 (커플용) 스키마
-- 실행: mysql -u root -p accountbook < server/src/db/schema.sql

-- 네이버 OAuth 로그인 전용. 비밀번호는 저장하지 않는다.
-- naver_id는 네이버가 사용자별로 내려주는 고유 식별자이고, email은 사용자가 제공에 동의하지 않으면 없을 수 있다.
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  naver_id VARCHAR(64) NOT NULL UNIQUE,
  email VARCHAR(255) NULL,
  name VARCHAR(100) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS households (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  invite_code VARCHAR(12) NOT NULL UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS household_members (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  user_id INT NOT NULL,
  role ENUM('owner', 'member') NOT NULL DEFAULT 'member',
  joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_household_user (household_id, user_id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  name VARCHAR(50) NOT NULL,
  type ENUM('income', 'expense') NOT NULL,
  color VARCHAR(7) NOT NULL DEFAULT '#888888',
  -- 데이트/기념일 관련 지출 카테고리 표시. TRUE인 카테고리들의 지출이 "연간 데이트 비용" 통계에 잡힌다.
  -- 기본 카테고리 중 '데이트', '기념일'이 TRUE이고, 여행 등 다른 카테고리도 통계 화면에서 켤 수 있다.
  is_date BOOLEAN NOT NULL DEFAULT FALSE,
  -- 카테고리 관리 화면에서 정한 순서 (작을수록 앞). 같으면 id 순.
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 금액은 원 단위 정수로 저장한다 (실수 오차 방지)
-- split_type: 'shared'(공동 지출, 둘이 나눠 부담)인지 'personal'(내 개인 지출,
--   정산 대상에서 빠짐)인지. income에는 의미 없고 기본값 그대로 둔다.
-- payer_share_percent: split_type='shared'일 때, 이 지출을 "실제로 낸 사람(user_id)"이
--   부담하는 비율(%). 50이면 1:1, 60이면 6:4로 낸 사람이 더 많이 부담. personal이면 쓰지 않는다.
CREATE TABLE IF NOT EXISTS transactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  user_id INT NOT NULL,
  category_id INT NULL,
  type ENUM('income', 'expense') NOT NULL,
  amount INT NOT NULL,
  memo VARCHAR(255),
  occurred_on DATE NOT NULL,
  split_type ENUM('shared', 'personal') NOT NULL DEFAULT 'shared',
  payer_share_percent TINYINT NOT NULL DEFAULT 50,
  -- "더치페이" 기능용: 공동 지출 중 특정 건만 그때그때 미리 정산해버린 경우 TRUE로 표시한다.
  -- TRUE가 되면 월간 정산(/summary/settlement) 계산에서 이 건은 빠진다(이미 처리됐으니까).
  is_settled BOOLEAN NOT NULL DEFAULT FALSE,
  -- 결제수단 (카드/현금/네이버페이). 지출에만 쓰고, 수입이나 고르지 않은 건 NULL("미지정").
  payment_method ENUM('card', 'cash', 'naverpay') NULL,
  -- 한 결제를 여러 카테고리로 나눴을 때, 나눠진 조각들이 같은 값(UUID)을 가진다. 안 나눈 내역은 NULL.
  -- 조각마다 금액·카테고리만 다르고 나머지(날짜·낸 사람·분담·결제수단)는 같다.
  bundle_id CHAR(36) NULL,
  -- 환불 기록이면 원래 지출의 id. 환불은 원래 지출의 카테고리·낸 사람·분담을 그대로 가진 "음수 금액 지출"이라
  -- 합계·예산·정산이 따로 계산하지 않아도 원래 금액에서 환불만큼 줄어든다. 원래 지출을 지우면 환불도 같이 지운다.
  refund_of INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
  INDEX idx_household_occurred (household_id, occurred_on),
  INDEX idx_household_bundle (household_id, bundle_id),
  INDEX idx_refund_of (refund_of)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 지출에 첨부하는 영수증 사진. 서버가 Vercel(서버리스)에서도 돌아서 로컬 디스크에 파일을 둘 수 없으므로
-- 이미지 바이트를 DB에 그대로 저장한다. 클라이언트가 업로드 전에 긴 변 1600px JPEG로 줄여서 보내므로
-- 한 장에 보통 수백 KB 수준이다. 거래 목록 조회가 무거워지지 않도록 transactions와 테이블을 분리했고,
-- 거래 1건당 사진 1장(다시 올리면 교체)이다. 거래가 지워지면 사진도 같이 지워진다.
CREATE TABLE IF NOT EXISTS transaction_receipts (
  transaction_id INT PRIMARY KEY,
  mime_type VARCHAR(50) NOT NULL,
  data MEDIUMBLOB NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 고정비 / 반복 지출 규칙. day_of_month는 모든 달에 존재하는 1~28일로 제한한다.
-- split_type/payer_share_percent는 위 transactions와 같은 의미이고, 매달 자동 생성되는
-- 거래에도 그대로 복사된다 (예: 월세를 매번 6:4로 나누기로 해뒀으면 자동 기록도 6:4로 찍힌다).
CREATE TABLE IF NOT EXISTS recurring_transactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  user_id INT NOT NULL,
  category_id INT NULL,
  type ENUM('income', 'expense') NOT NULL,
  amount INT NOT NULL,
  memo VARCHAR(255),
  day_of_month TINYINT NOT NULL,
  start_month CHAR(7) NOT NULL,
  last_generated_month CHAR(7) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  split_type ENUM('shared', 'personal') NOT NULL DEFAULT 'shared',
  payer_share_percent TINYINT NOT NULL DEFAULT 50,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 자주 쓰는 지출 템플릿 (예: "스타벅스 아메리카노 2개"). 빠른 입력에서 한 번 누르면 오늘 날짜로 바로 기록된다.
-- 가계부 구성원 모두가 같이 쓰고, 누른 사람이 "낸 사람(user_id)"으로 기록된다. 그래서 여기 user_id는
-- 템플릿을 만든 사람일 뿐 거래의 작성자와는 무관하다. name은 기록될 때 거래의 메모로 그대로 들어간다.
CREATE TABLE IF NOT EXISTS expense_templates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  user_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  amount INT NOT NULL,
  category_id INT NULL,
  split_type ENUM('shared', 'personal') NOT NULL DEFAULT 'shared',
  payer_share_percent TINYINT NOT NULL DEFAULT 50,
  -- 이 템플릿으로 기록할 때 쓸 결제수단 (transactions.payment_method와 같은 의미)
  payment_method ENUM('card', 'cash', 'naverpay') NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "이거 사도 될까?" — 큰 지출 전에 상대방에게 미리 물어보는 요청/승인 흐름.
-- status: pending(대기) → approved(승인) / rejected(거절) / cancelled(요청자가 취소)
--         approved → purchased(요청자가 실제로 사서 지출로 기록함, transaction_id에 그 거래가 연결됨)
-- 승인/거절은 요청자가 아닌 다른 구성원만 할 수 있다. split_type/payer_share_percent는 구매 기록 시 그대로 쓰인다.
CREATE TABLE IF NOT EXISTS purchase_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  requester_id INT NOT NULL,
  title VARCHAR(100) NOT NULL,
  amount INT NOT NULL,
  category_id INT NULL,
  split_type ENUM('shared', 'personal') NOT NULL DEFAULT 'shared',
  payer_share_percent TINYINT NOT NULL DEFAULT 50,
  status ENUM('pending', 'approved', 'rejected', 'cancelled', 'purchased') NOT NULL DEFAULT 'pending',
  responder_id INT NULL,
  response_note VARCHAR(255) NULL,
  responded_at DATETIME NULL,
  transaction_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (responder_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
  INDEX idx_household_status (household_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 정산 송금 기록. 정산 카드에서 "보냈어요"를 누르면 sent로 생기고, 받는 사람이 "받았어요"를 누르면 confirmed.
-- 그 달 정산은 이 송금들을 뺀 나머지만 다시 계산한다 (utils/settlement.ts의 applyPayments).
-- month는 어느 달 정산에 대한 송금인지 (보낸 날짜와 다를 수 있다: 11월분을 12월 2일에 보냄).
CREATE TABLE IF NOT EXISTS settlement_payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  month CHAR(7) NOT NULL,
  from_user_id INT NOT NULL,
  to_user_id INT NOT NULL,
  amount INT NOT NULL,
  status ENUM('sent', 'confirmed') NOT NULL DEFAULT 'sent',
  sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_household_month (household_id, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 고정비 자동 감지에서 "아니에요"로 넘긴 메모. 가계부 구성원 모두에게 다시 권하지 않는다.
-- memo_key는 태그·공백·대소문자를 뺀 비교용 메모 (utils/recurringDetect.ts의 memoKey).
CREATE TABLE IF NOT EXISTS recurring_suggestion_dismissals (
  household_id INT NOT NULL,
  memo_key VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, memo_key),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 카테고리별 월간 예산
CREATE TABLE IF NOT EXISTS budgets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  category_id INT NOT NULL,
  month CHAR(7) NOT NULL,
  amount_limit INT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_budget (household_id, category_id, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS savings_goals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  household_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  target_amount INT NOT NULL,
  current_amount INT NOT NULL DEFAULT 0,
  target_date DATE NULL,
  -- 자동 적립: 매달 auto_day일(1~28)에 auto_amount원을 auto_user_id(설정한 사람) 이름으로 적립한다.
  -- auto_last_month는 마지막으로 자동 적립한(또는 건너뛰기로 한) 달. 설정 안 했으면 넷 다 NULL.
  auto_amount INT NULL,
  auto_day TINYINT NULL,
  auto_user_id INT NULL,
  auto_last_month CHAR(7) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS savings_goal_contributions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  goal_id INT NOT NULL,
  user_id INT NOT NULL,
  amount INT NOT NULL,
  memo VARCHAR(255),
  contributed_on DATE NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (goal_id) REFERENCES savings_goals(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
