-- UNTESTED macOS Photos helper: list/add UUIDs in an album (idempotent add).
-- Usage:
--   osascript helpers/add-to-album.applescript list "Sessions"
--   osascript helpers/add-to-album.applescript add "Sessions" "<uuid>"
-- Never exports media; album membership only.

on run argv
  if (count of argv) < 2 then
    error "usage: list|add ALBUM [UUID]"
  end if
  set cmd to item 1 of argv
  set albumName to item 2 of argv

  tell application "Photos"
    if cmd is "list" then
      set ids to {}
      try
        set theAlbum to album albumName
        repeat with m in (get media items of theAlbum)
          set end of ids to (id of m as text)
        end repeat
      end try
      set AppleScript's text item delimiters to linefeed
      return ids as text
    else if cmd is "add" then
      if (count of argv) < 3 then error "add requires UUID"
      set targetId to item 3 of argv
      set theAlbum to album albumName
      try
        set theItem to media item id targetId
        add theItem to theAlbum
      end try
      return "ok"
    else
      error "unknown command"
    end if
  end tell
end run
