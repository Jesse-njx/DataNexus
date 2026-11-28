"""widen pipeline_runs.pipeline_version

The value joins every stage version ("dn-pipeline@1.0+dn-parsers@1.0+...") and is longer than 40 characters.
SQLite does not enforce the length; Postgres does.

Revision ID: 0003
Revises: 0002
"""
from alembic import op
import sqlalchemy as sa


revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('pipeline_runs') as batch:
        batch.alter_column('pipeline_version', existing_type=sa.String(length=40), type_=sa.String(length=200),
                           existing_nullable=False)


def downgrade() -> None:
    with op.batch_alter_table('pipeline_runs') as batch:
        batch.alter_column('pipeline_version', existing_type=sa.String(length=200), type_=sa.String(length=40),
                           existing_nullable=False)
