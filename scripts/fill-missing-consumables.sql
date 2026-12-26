-- 仅供 online-wallet.mjs 的内存副本执行，缺失行在副本中按零处理。
UPDATE wallet SET quantity = 1000000 WHERE kind = 'consumable' AND quantity = 0;
