#!/bin/bash

cd "$(dirname "$0")" || exit 1

if curl -fsS "http://localhost:4173/api/health" >/dev/null 2>&1; then
  open "http://localhost:4173"
  exit 0
fi

npm start &
jojo_server_pid=$!
sleep 1
open "http://localhost:4173"
wait "$jojo_server_pid"
