#!/usr/bin/env python3
"""Write a copy of profiles/chats.json whose Research chats were last used today, yesterday, three days ago and 35 days ago, counted from now.

Usage: make_dated_chats.py <out.json>
"""
import json
import sys
import time
from copy import deepcopy
from pathlib import Path

DAY = 86400
BACK = {'local-0101': 60, 'local-0102': DAY, 'local-0103': 3 * DAY}
EXTRA = {'id': 'local-0104', 'title': 'File the old receipts', 'last_active_back': 35 * DAY,
         'rows': [{'role': 'user', 'text': 'File last year’s receipts.'}, {'role': 'assistant', 'text': 'Filed them by month.'}]}

source = json.loads((Path(__file__).parent / 'profiles' / 'chats.json').read_text())
now = int(time.time())
chats = deepcopy(source['chats']['research'])
for chat in chats:
    chat['last_active'] = now - BACK[chat['id']]
extra = {key: value for key, value in EXTRA.items() if key != 'last_active_back'}
extra['last_active'] = now - EXTRA['last_active_back']
source['chats']['research'] = [*chats, extra]
Path(sys.argv[1]).write_text(json.dumps(source, indent=2) + '\n')
