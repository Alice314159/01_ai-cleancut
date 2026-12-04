"""Atomic, persistent undo/redo. Never overwrite edits from another client or ASR."""
from sqlalchemy import text
from app.models import EditDecision, EditHistory

FIELDS = ('id', 'start_ms', 'end_ms', 'action', 'reason', 'text', 'confidence', 'source',
          'hard_protected', 'review_required', 'accepted', 'revision',
          'replacement_version_id', 'replacement_duration_ms')


def snapshot(db, session_id):
    db.flush()
    return [{key: getattr(d, key) for key in FIELDS} for d in
            db.query(EditDecision).filter_by(session_id=session_id).order_by(EditDecision.id).all()]


def comparable(rows):
    return [{key: value for key, value in row.items() if key != 'revision'}
            for row in sorted(rows, key=lambda row: row['id'])]


def record(db, session_id, before, label):
    after = snapshot(db, session_id)
    if comparable(before) == comparable(after):
        return
    db.query(EditHistory).filter_by(session_id=session_id, applied=False).delete(synchronize_session=False)
    db.add(EditHistory(session_id=session_id, label=label, before=before, after=after))


def entries(db, session_id):
    undo = db.query(EditHistory).filter_by(session_id=session_id, applied=True).order_by(EditHistory.id.desc()).first()
    redo = db.query(EditHistory).filter_by(session_id=session_id, applied=False).order_by(EditHistory.id).first()
    return undo, redo


def status(db, session_id):
    undo, redo = entries(db, session_id)
    current = comparable(snapshot(db, session_id))
    return dict(canUndo=bool(undo and comparable(undo.after) == current),
                canRedo=bool(redo and comparable(redo.before) == current),
                undoLabel=undo.label if undo else None, redoLabel=redo.label if redo else None)


def restore(db, session_id, direction, revisions):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    current = snapshot(db, session_id)
    if {d['id']: d['revision'] for d in current} != revisions:
        raise ValueError('剪辑选择已变化，请刷新后再撤销或重做')
    undo, redo = entries(db, session_id)
    entry = undo if direction == 'undo' else redo
    if entry is None:
        raise ValueError('没有可撤销或重做的操作')
    expected, desired = (entry.after, entry.before) if direction == 'undo' else (entry.before, entry.after)
    if comparable(current) != comparable(expected):
        raise ValueError('转写或其他操作已改变剪辑列表，无法安全恢复此操作')
    # Include earlier undo states: deleting then recreating a decision must never
    # reuse a revision still held by another browser (the ABA problem).
    revisions_seen = {}
    history = db.query(EditHistory).filter_by(session_id=session_id).all()
    for rows in [current] + [rows for command in history for rows in (command.before, command.after)]:
        for row in rows:
            revisions_seen[row['id']] = max(revisions_seen.get(row['id'], -1), row['revision'])
    wanted = {row['id']: row for row in desired}
    existing = {d.id: d for d in db.query(EditDecision).filter_by(session_id=session_id).all()}
    for key, decision in existing.items():
        if key not in wanted:
            db.delete(decision)
    for key, row in wanted.items():
        decision = existing.get(key)
        revision = revisions_seen.get(key, row['revision']) + 1
        if decision is None:
            decision = EditDecision(session_id=session_id)
            db.add(decision)
        for field, value in row.items():
            setattr(decision, field, value)
        decision.revision = revision
    restored = snapshot(db, session_id)
    # Retain revisions of recreated decisions across repeated undo/redo cycles.
    if direction == 'undo':
        entry.before = restored
    else:
        entry.after = restored
    entry.applied = direction != 'undo'
    db.commit()
