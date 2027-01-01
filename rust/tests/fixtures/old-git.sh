#!/bin/sh
for arg do
  shift
  if [ "$arg" = --path-format=absolute ]; then
    echo "$arg"
  else
    set -- "$@" "$arg"
  fi
done
PATH=${PATH#*:}
exec git "$@"
