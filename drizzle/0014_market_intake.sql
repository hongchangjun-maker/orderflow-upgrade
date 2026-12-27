-- Additive. Unique request keys survive retries; payload cleared after completion.
CREATE TABLE of_intake(
 id INTEGER PRIMARY KEY AUTOINCREMENT, shop TEXT NOT NULL, form_id INTEGER NOT NULL REFERENCES of_forms(id),
 request_id TEXT NOT NULL, digest TEXT NOT NULL, payload TEXT, actor TEXT NOT NULL,
 created INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 status INTEGER NOT NULL DEFAULT 0, result TEXT, UNIQUE(form_id,request_id)
);
CREATE INDEX of_intake_queue ON of_intake(form_id,id) WHERE status=0;
CREATE INDEX of_intake_open ON of_intake(status,lease,form_id) WHERE status=0;
CREATE TABLE of_waitlist(
 id INTEGER PRIMARY KEY AUTOINCREMENT, shop TEXT NOT NULL, form_id INTEGER NOT NULL REFERENCES of_forms(id),
 receipt TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES of_items(id), qty INTEGER NOT NULL CHECK(qty>0),
 title TEXT NOT NULL, name TEXT NOT NULL, mobile TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
 created_at TEXT NOT NULL, UNIQUE(receipt,item_id)
);
CREATE INDEX of_waitlist_form ON of_waitlist(form_id,state,id);
CREATE TABLE of_packing(shop TEXT NOT NULL, order_key TEXT PRIMARY KEY REFERENCES of_orders(key), worker TEXT NOT NULL, packed INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX of_order_form_day ON of_orders(shop,form_id,order_date,id);
CREATE TRIGGER of_cancel_wait AFTER UPDATE OF status ON of_orders WHEN NEW.status='40' AND OLD.status<>'40'
BEGIN UPDATE of_waitlist SET state='cancelled' WHERE receipt=NEW.key AND state='open'; END;
